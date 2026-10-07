# M1-09 — Database follow-ups from the M1-02 review (design)

Status: draft for gate 1 (designer, 2026-10-03). Card: `kanban/cards/M1-09-db-followups.md`.
Inputs: `docs/design/schema.md` (Loader contract, rule 6), `docs/design/M1-10-soft-deletes.md`, the Review
sections of M1-02, M1-06, M1-08 and M1-10, and the code on `main` at 0097473.

## 1. Context and scope

M1-09 is a batch of small `packages/db` corrections parked by four reviews, plus four decisions. Nothing
here changes what any loader writes. The changes fall into six groups.

| Group | Card items (numbered in card order, §8.1) |
|---|---|
| Loader contracts | A1, A9 insert-only placeholder; A7a `keepKeys` validation; A7d a foreign-key column in every `markRowsRemoved` scope; A4, A6, A21 JSDoc corrections |
| Guards for readers and reviewers | A7c foreign-key walk pinning the removable-parent edges; A7e narrower DELETE guard |
| Test infrastructure | A3 lock-contention cleanup; A7b per-call delete guards; A14 lock timeouts and a cheaper conformance suite; A18 no `process.env` mutation; A20 throwaway-database cleanup |
| Scripts and tooling | A11 `loadEnv()` and `JustUsError`; A12 `db-reset` host guard; A13 drizzle zero-diff in `just check`; A5 database-name decoding that matches `pg` |
| Exports | A19 `INDIANA_STATE_FIPS` from `@just-us/db` |
| Decisions and policy text | A15 (with A8, already recorded), A16, A17, A21 |

Two items are ingest work. Following the orchestrator's instruction, they are written as precise requests to
M1-13 (§1.3) instead of being implemented here: A2/A21 (the Indiana run-level lock) and A22 (exact-scope
abandonment). A10 is already met on `main` (§8.1).

**Non-goals.**
- No schema change and no migration (§1.1).
- No change to what any loader writes, which outcomes it reports, or how it orders rows. Only the
  *row-lock strength* of insert-only conflicts changes (A1).
- No PostgreSQL 18 upgrade. A6 is a dated note only.
- No runtime check of the transaction isolation level in `replaceChildSet`. A4 is documentation (see §9).
- No automatic sweep of throwaway databases at test start. A20 is a manual recipe (see §9).
- No edits to `packages/ingest` in this card: those are requests to M1-13 (§1.3). The one `packages/geo` edit
  is the A19 import swap.
- Indiana's bill loader keeps managing `slug`. This design documents what that costs (§3.1) but does not
  change M1-06's ownership decision.
- `summaries`' foreign keys keep `on delete cascade` (decision A15, §10 Q1).
- No new dependencies. The lockfile does not change.

### 1.1 Schema changes

None. Nothing in this card needs a new column, constraint, or index. The A15 alternative (`on delete
restrict` on the `summaries` foreign keys) would be a non-additive constraint change. It is not proposed
here (§10 Q1).

### 1.2 Documentation changes (the orchestrator applies them on `main`)

Agents do not edit `docs/design/schema.md`. These edits land with the card's merge.

1. **schema.md, "Loader contract", concurrency paragraph.** Replace the last two sentences ("Callers running
   loaders concurrently … with a per-scope advisory lock.") with:
   > The loaders take no lock beyond the child-set lock. A caller that can run concurrently with another
   > writer of the same keys either serializes the writers or retries the whole enclosing transaction on
   > SQLSTATE 40P01/40001. `ingest federal` holds a run-level advisory lock for its whole run. `ingest indiana`
   > holds a per-bill transaction lock, and gains a run-level lock with M1-13 (request R1). The guarantees
   > assume READ COMMITTED, Postgres's default: under REPEATABLE READ or SERIALIZABLE a statement's snapshot
   > can predate the lock wait, so a concurrent replacement's rows can stay live beside this one's.

   When M1-13 merges with R1, the orchestrator replaces the `ingest indiana` sentence with "`ingest indiana`
   holds one too, plus a per-bill transaction lock".
2. **schema.md, "Loader contract", new paragraph "Row locks".**
   > On conflict, Postgres locks the existing row in the strength the SET list implies, whether or not the
   > update's WHERE then skips the row: FOR NO KEY UPDATE when no assigned column belongs to a primary key or
   > a unique constraint or index, FOR UPDATE otherwise. FOR UPDATE blocks the FOR KEY SHARE that a foreign-key
   > check takes when another transaction inserts a child of that row. Insert-only calls assign `updated_at`
   > (or another non-key column) as their never-executed placeholder, so they take FOR NO KEY UPDATE.
   > Managing a key column, such as `slug` or a district's seat columns, takes FOR UPDATE on every conflicting
   > row until the transaction ends.
3. **schema.md, "Loader contract", `markRowsRemoved` line.** Append: "`scope` must include a foreign-key
   column (a parent), and every `keepKeys` element must be a non-empty string."
4. **schema.md, new subsection "Writing legislators, identifiers and terms" (A17)**, under "Notes on specific
   decisions". The text is the policy in §4.9.
5. **schema.md, `legislative_sessions` DDL comment on `start_on`/`end_on`** (A16, if Dakota accepts §10 Q2):
   `-- seed-owned where the seed has the row (human-verified, git-tracked); Indiana ingest fills nulls only and
   keeps Open States' dates in raw; federal ingest re-asserts the computed 20th-Amendment dates.`
6. **schema.md, `ingest_runs` DDL comment on `scope`** (A22): `-- scopes are matched exactly; a family prefix
   always ends in ':' ('federal:', 'indiana:')`.
7. **schema.md, "Loader contract", PG 18 note (A6).** Append the dated note from §3.6.
8. **CLAUDE.md, Commands block.** Add `just db-clean-test` and note that `just check` also runs
   `db-check-migrations`.

### 1.3 Requests to M1-13 (ingest)

M1-13 is in design in parallel. These requests are the ingest half of A2, A21 and A22. M1-09's acceptance
items A2, A21 (lock part) and A22 are met when M1-13 merges with R1 and R2. The orchestrator decides whether to
move those three items to M1-13's card or to keep M1-09 open until then.

**R1. A run-level advisory lock for `ingest indiana`** (A2, A21; recommendation in §10 Q3).
- Add `INDIANA_INGEST_ADVISORY_LOCK_KEY = 0x4a55_0106` beside `FEDERAL_INGEST_ADVISORY_LOCK_KEY` (0x4a55_0104).
  It is a single `bigint` key. Postgres keeps single-key and two-key advisory locks in separate spaces
  (`pg_locks.objsubid` 1 vs 2), so it does not collide with the per-bill lock
  `pg_advisory_xact_lock(INDIANA_BILL_ADVISORY_LOCK_NAMESPACE, hashtext(source_id))`, which shares the number.
- Wrap all of `runIndianaIngest` (sessions, people, bills, hydration and the DB-only re-resolution) in
  `withTryAdvisoryLock(pool, INDIANA_INGEST_ADVISORY_LOCK_KEY, …)`. A second run fails fast with
  `IngestAlreadyRunningError` and exit code 1, as `ingest federal` does. Whether a `--dry-run` takes the lock
  follows the federal command.
- Keep the per-bill transaction lock. It also serializes writers outside the command, such as tests and future
  tools.
- Test: with the lock held on another connection, `runIndianaCommand` returns exit 1, names the lock, and
  writes no `ingest_runs` row. This mirrors `run-federal-ingest.integration.test.ts:110`.

**R2. Exact-scope stale-run abandonment** (A22).
- Change `IngestRunStore.abandonStaleRuns` to take an explicit match:
  ```ts
  type StaleRunMatch =
    | { readonly scope: string }                      // exactly this scope
    | { readonly scopePrefix: `${string}:` };         // a family: the prefix must end at a ':' boundary
  readonly abandonStaleRuns: (source: SourceSystem, match: StaleRunMatch) => Promise<number>;
  ```
  SQL: `scope = $1` for an exact match, `starts_with(scope, $1)` for a family. The template-literal type makes
  a prefix that does not end in ':' a compile error, and a runtime check (`InvalidIngestOptionsError` or a
  plain `RangeError`, M1-13's choice) catches casts.
- Migrate the callers: federal `{ scopePrefix: 'federal:' }`, crosswalk `{ scope: 'federal:identifiers' }`,
  Senate session `{ scope: 'senate:votes:{c}-{s}' }`.
- Indiana, under R1's lock, calls `abandonStaleRuns('openstates', { scopePrefix: 'indiana:' })` right after
  acquiring it. Every `running` Indiana row is stale at that point, because no other Indiana run can hold the
  lock. A family sweep also closes a killed run's row for another session (`indiana:bills:2025` while 2026 runs),
  which an exact match on this run's scopes would leave `running` forever.
- Replace the JSDoc paragraph ("The match is a plain prefix … needs exact matching first (M1-09)") with the
  contract: "`{ scope }` closes exactly that scope; `{ scopePrefix }` closes a family and must end in ':'. Call
  only while holding the advisory lock that covers every scope matched."
- Tests: `indiana:bills:2018` and `indiana:bills:2018ss1` both `running`; an exact match on the first closes
  only the first; `{ scopePrefix: 'indiana:' }` closes both; a prefix without ':' is rejected.

**Not requested.** A10's test already exists (§8.1). No other ingest change is needed: every current
`markRowsRemoved` caller already includes a foreign-key column in its scope (Indiana `votes.bill_id`, Senate
`votes.session_id`, federal terms `terms.legislator_id`), so A7d breaks no ingest code.

### 1.4 Coordination with parallel cards

- **M1-14** (implementation) edits `packages/geo/src/districts/resolve-districts.ts`. A19 changes two import
  lines in the same file. The implementer does the geo step last and rebases on `main` if M1-14 has merged.
  Otherwise whichever card merges second resolves a two-line import conflict.
- **M1-13** (design) adds a `just dump-production` recipe. This card edits `check`, `db-reset` and adds two
  recipes. Expect a trivial justfile merge.
- **M1-12** (design) covers the HTTP client, budgets, alerting and QA. It is not expected to touch `packages/db`
  or the `env/` and `errors/` modules of `@just-us/shared`, which A11 uses unchanged.

## 2. Module layout

`~` changed, `+` new, `−` deleted. Paths are under `packages/db/src/` unless they start at the repo root.

```
loaders/conflict-update.ts            ~ insert-only placeholder = updated_at, else first non-key column, else first
                                        conflict-target column (all-key tables); self-assignment; JSDoc row locks
loaders/unique-key-columns.ts         + listUniqueKeyColumnNames(table): columns of a PK, unique constraint or unique index
loaders/mark-rows-removed.ts          ~ keepKeys elements validated; scope must name a foreign-key column; JSDoc
loaders/replace-child-set.ts          ~ JSDoc: READ COMMITTED only; caller-contract concurrency wording
loaders/upsert-by-source-key.ts       ~ JSDoc: concurrency claim corrected; PG 18 pointer
loaders/upsert-by-natural-key.ts      ~ JSDoc: concurrency claim corrected
loaders/upsert-outcome.ts             ~ TODO(PG18) block: RETURNING old/new replaces xmax and the three pre-reads
removable-table.ts                    ~ JSDoc: points at the pinned edge list in removable-table.test.ts
advisory-lock.ts                      ~ acquireSessionAdvisoryLock with lock_timeout; withSessionAdvisoryLock takes a wait
migrations.ts                         ~ applyMigrations(handle, { lockTimeoutMillis }); DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS
errors.ts                             ~ DbError extends JustUsError; + AdvisoryLockTimeoutError, DatabaseResetRefusedError,
                                        ScriptUsageError
database-admin.ts                     ~ node-postgres re-encoding first; ParsedDatabaseConnectionString + host, isLocalServer;
                                        + listDatabaseSessionCounts, dropDatabaseIfIdle (for db-clean-test)
reset-guard.ts                        + pure: parseResetArguments, assertDatabaseResettable, PROTECTED_DATABASE_NAME_SUFFIX
throwaway-databases.ts                + pure: buildFreshDatabaseName, isThrowawayDatabaseName, planThrowawayCleanup
clean-test-databases.ts               + script behind `just db-clean-test` (drops idle throwaways; --dry-run)
environment.ts                        − replaced by loadEnv()
migrate.ts                            ~ loadEnv(); DATABASE_URL revealed at the point of use
seed.ts                               ~ loadEnv()
reset.ts                              ~ loadEnv(); argv; guards before any statement
run-script.ts                         ~ formats any JustUsError as `CODE: message`
seed/index.ts                         ~ re-export INDIANA_STATE_FIPS; JSDoc: session-date ownership (A16)
index.ts                              ~ export INDIANA_STATE_FIPS, the new errors, DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS
schema/people.ts                      ~ JSDoc on legislatorIdentifiers and terms: the write policy (A17); no DDL change
testing/test-database.ts              ~ connectTestDatabase({ connectionString }); lock wait with timeout
testing/use-test-database.ts          ~ lock and migration timeouts; sweeps leftover delete guards after taking the lock
testing/forbid-deletes.ts             ~ one trigger function per call; dropLeftoverDeleteGuards(pool)
testing/fresh-database.ts             ~ names from buildFreshDatabaseName; exports buildFreshDatabaseConnectionString
testing/lock-contention.ts            ~ releases every holder already taken when a later stage or setup step throws
testing/index.ts                      ~ exports the new testing helpers and constants
```

Tests (details in §8.2):

```
loaders/conflict-update.test.ts                               ~ placeholder per table, self-assignment
loaders/unique-key-columns.test.ts                            + every schema table's key columns
loaders/insert-only-lock-strength.integration.test.ts         + FOR KEY SHARE NOWAIT beside an insert-only conflict
loaders/mark-rows-removed.validation.test.ts                  + keepKeys and scope validation, untouchable executor
loaders/soft-delete-convention.acceptance.test.ts             ~ narrowed guard + scanner cases
removable-table.test.ts                                       ~ foreign-key walk: the pinned removable-parent edges
advisory-lock.test.ts                                         ~ timeout statements, 55P03 mapping, client destroyed
advisory-lock.integration.test.ts                             + a real wait times out with AdvisoryLockTimeoutError
database-admin.test.ts                                        ~ parity table against new pg.Client(...); isLocalServer table
database-admin.integration.test.ts                            + dropDatabaseIfIdle: idle dropped, held-open reported in use
no-env-mutation.test.ts                                       + no db file assigns or deletes a process.env key
seed/seed.integration.test.ts                                 ~ a re-seed restores the seeded 2026 dates (A16)
reset-guard.test.ts                                           + argv and guard decision tables
throwaway-databases.test.ts                                   + name shapes and the cleanup plan
run-script.test.ts                                            ~ JustUsError and EnvValidationError formatting
errors.test.ts                                                ~ DbError is a JustUsError
migration-and-scripts.acceptance.integration.test.ts          ~ injected connection string; fresh names; reset guard runs
schema/schema-conformance.acceptance.integration.test.ts      ~ one catalog snapshot in beforeAll; no truncation
testing/lock-contention.integration.test.ts                   ~ a failing later stage surfaces at once
testing/forbid-deletes.integration.test.ts                    ~ nesting keeps the outer guard; prefix-based leftovers
testing/test-database.integration.test.ts                     + lock timeout message; injected string
seed/indiana-state-fips.test.ts                               + INDIANA_STATE_FIPS is '18' and prefixes every seeded GEOID
(a handful of existing soft-delete tests)                     ~ scopes gain votes.sessionId (§8.3)
```

Outside `packages/db`:

```
packages/geo/src/districts/indiana-district-index.ts          ~ local INDIANA_STATE_FIPS removed
packages/geo/src/districts/resolve-districts.ts               ~ INDIANA_STATE_FIPS imported from @just-us/db
packages/geo/src/districts/indiana-district-index.test.ts     ~ drift test removed (moved to db)
justfile                                                      ~ check gains db-check-migrations; db-reset forwards args;
                                                                + db-check-migrations, + db-clean-test
.gitignore                                                    ~ packages/db/.drizzle-check-*/
vitest.config.ts                                              ~ comment: hookTimeout must exceed the lock timeouts' sum
tools/justfile-db-recipes.acceptance.integration.test.ts      + check runs the zero-diff step; db-reset argv; mismatch fails
```

## 3. Public interfaces

The code below is compilable in spirit: imports are abbreviated, and bodies appear only where they carry the
contract. TypeScript keys are camelCase; SQL names are snake_case.

### 3.1 Insert-only placeholder and row-lock strength (A1, A9)

**The facts this relies on** (PostgreSQL 17 source, `ExecOnConflictUpdate` → `ExecUpdateLockMode`). On
conflict, Postgres locks the existing row *before* it evaluates the DO UPDATE's WHERE. The lock mode depends on
the SET list's target columns: `LockTupleExclusive` (FOR UPDATE) if any of them is in
`INDEX_ATTR_BITMAP_KEY`, otherwise `LockTupleNoKeyExclusive` (FOR NO KEY UPDATE). `INDEX_ATTR_BITMAP_KEY`
holds the columns of unique, non-partial, non-expression indexes, which includes primary keys and unique
constraints. A foreign-key check from a child insert takes FOR KEY SHARE on the parent row. FOR KEY SHARE
conflicts with FOR UPDATE and not with FOR NO KEY UPDATE.

Today an insert-only call on a non-removable table assigns `excluded.<first conflict-target column>`
(`conflict-update.ts:50-55`), for example `source` on `bills`. That column is a key column, so every conflicting
row is locked FOR UPDATE until the transaction ends. A concurrent insert of a child of that row (a
`bill_actions` row, or a vote's `bill_id`) then blocks on its foreign-key check. Removable tables are
unaffected, because their insert-only `set` assigns `removed_at` (and `updated_at`), which are not key columns
(A9).

```ts
// loaders/unique-key-columns.ts (new)
import { getTableConfig, IndexedColumn, type PgTable } from 'drizzle-orm/pg-core';
import { is } from 'drizzle-orm';

/**
 * SQL names of the columns of `table` that belong to its primary key, a unique constraint, or a unique
 * index: the columns whose assignment in ON CONFLICT DO UPDATE locks the conflicting row FOR UPDATE.
 * Conservative on purpose: partial unique indexes count, although Postgres leaves them out of the
 * lock-strength decision. Expression parts of an index name no column and are skipped.
 * Sources: column-level `.primaryKey()`/`.unique()`, `primaryKey({ columns })`, `unique().on()`,
 * `uniqueIndex().on()`.
 */
export function listUniqueKeyColumnNames(table: PgTable): ReadonlySet<string> {
  const config = getTableConfig(table);
  const indexColumns = config.indexes
    .filter((index) => index.config.unique)
    .flatMap((index) => index.config.columns)
    .flatMap((column) => (is(column, IndexedColumn) && column.name !== undefined ? [column.name] : []));
  return new Set([
    ...config.columns.filter((column) => column.primary || column.isUnique).map(({ name }) => name),
    ...config.primaryKeys.flatMap((key) => key.columns.map(({ name }) => name)),
    ...config.uniqueConstraints.flatMap((constraint) => constraint.columns.map(({ name }) => name)),
    ...indexColumns,
  ]);
}
```

```ts
// loaders/conflict-update.ts (changed)

/**
 * The column an insert-only conflict update on a non-removable table assigns only because SQL needs one
 * assignment. Its WHERE is `false`, so the assignment never runs, and the column's only effect is the
 * row-lock strength. So it is a non-key column:
 * 1. `updated_at`, when the table has it (every source-keyed table does; pinned by unique-key-columns.test.ts);
 * 2. else the first column, in declaration order, outside every primary key, unique constraint and unique
 *    index;
 * 3. else the first conflict-target column. That happens only on a table whose every column is a key column
 *    (`legislator_identifiers` today). It takes FOR UPDATE, which blocks nothing because no foreign key
 *    references such a table (pinned by unique-key-columns.test.ts).
 */
export function selectInsertOnlyPlaceholder(
  table: PgTable,
  conflictTarget: readonly [TableColumnEntry, ...ReadonlyArray<TableColumnEntry>],
): TableColumnEntry;

export function buildConflictUpdate<TTable extends PgTable>(
  table: TTable,
  managed: ReadonlyArray<TableColumnEntry>,
  conflictTarget: readonly [TableColumnEntry, ...ReadonlyArray<TableColumnEntry>],
): ConflictUpdate<TTable>;
// Insert-only, non-removable branch, changed:
//   const placeholder = selectInsertOnlyPlaceholder(table, conflictTarget);
//   set = { [placeholder.key]: sql`${placeholder.column}` }   // self-assignment, e.g. "bills"."updated_at"
//   setWhere = sql`false`
// The self-assignment writes the stored value even if a future change made the WHERE true. Every other
// branch is unchanged.
```

**JSDoc text for `buildConflictUpdate`.** Replace the insert-only bullet with:

> - With no managed columns the call is insert-only. On a removable table `set` clears `removed_at` (and stamps
>   `updated_at`), and `setWhere` is `removed_at is not null`: a removed row is restored, every other column
>   keeps its stored value, and a live row is not written. On any other table `setWhere` is `false`, and `set`
>   assigns one non-key column to itself (`selectInsertOnlyPlaceholder`, normally `updated_at`) only because
>   SQL needs an assignment.
> - Row locks: Postgres locks every conflicting row when the DO UPDATE action is taken, whatever the WHERE says,
>   so a follow-up lookup in the same transaction always finds the row. The lock is FOR NO KEY UPDATE when `set`
>   assigns no key column (a column of a primary key, unique constraint or unique index), and FOR UPDATE
>   otherwise. FOR UPDATE blocks other transactions' inserts of rows referencing the locked row (their
>   foreign-key check takes FOR KEY SHARE) until this transaction ends. Insert-only calls and calls managing
>   only non-key columns take FOR NO KEY UPDATE. Managing a key column takes FOR UPDATE on every conflicting
>   row, changed or not. Examples are `slug` (the member loaders leave it out and set it on insert only;
>   Indiana's bill loader manages it under its per-bill lock) and the seat columns of `districts`, which the
>   district seed manages.

The same "Row locks" note, shortened to two sentences, goes on the `managedColumns` option of all three loaders
("Managing a column of a unique constraint, such as `slug`, locks every conflicting row FOR UPDATE; see
`buildConflictUpdate`").

### 3.2 `markRowsRemoved`: `keepKeys` and `scope` validation (A7a, A7d)

```ts
// loaders/mark-rows-removed.ts (changed parts)
export interface MarkRowsRemovedInput<TTable extends RemovableTable> {
  readonly table: TTable;
  /**
   * The rows the set covers: every condition must hold. At least one condition must be on a foreign-key
   * column of `table`, a parent such as `votes.billId`, `votes.sessionId`, `terms.legislatorId` or
   * `subscriberDistricts.subscriberId`. A call then covers the children of named parents and never a whole
   * source. A scope of `votes.source` alone would mark every other bill's votes.
   */
  readonly scope: readonly [RemovalScopeCondition, ...ReadonlyArray<RemovalScopeCondition>];
  /** Identifies a member of the set, e.g. `votes.sourceId`, `terms.id`, `subscriberDistricts.districtId`. */
  readonly keyColumn: AnyPgColumn<{ data: string; notNull: true }>;
  /**
   * Members that stay live, each a non-empty string. Every other live row in scope is marked removed; an
   * empty list marks them all. A null element is rejected: `not (key = any(array[…, null]))` is unknown for
   * every key not in the list, so it would silently mark nothing.
   */
  readonly keepKeys: ReadonlyArray<string>;
}
```

Two module-private checks join the existing fail-fast validation, before any statement. The order is: table,
scope columns and values, **scope names a parent**, key column, **keep keys**.

```ts
/** The column instances on the child side of each of `table`'s foreign keys. */
function listForeignKeyColumns(table: PgTable): ReadonlySet<AnyPgColumn> {
  return new Set(getTableConfig(table).foreignKeys.flatMap((foreignKey) => foreignKey.reference().columns));
}

/**
 * Throws InvalidLoaderArgumentError unless some scope condition is on a foreign-key column, e.g.
 * `markRowsRemoved on "votes" needs a scope condition on a foreign-key column (session_id, bill_id):
 * without one the scope can cover every parent's rows`.
 */
function assertScopeNamesParent(table: RemovableTable, scope: ReadonlyArray<RemovalScopeCondition>): void;

/**
 * Throws InvalidLoaderArgumentError for the first element that is not a non-empty string, e.g.
 * `keepKeys[3] for "votes" is null: every kept key must be a non-empty string`. The type already says
 * string; this catches casts and arrays assembled at run time.
 */
function assertKeepKeysAreKeys(tableName: string, keepKeys: ReadonlyArray<unknown>): void;
```

The contract bullet "Fails fast … in these cases" gains: "no scope condition is on a foreign-key column, or a
`keepKeys` element is not a non-empty string". The bullet "Takes no lock of its own. The caller serializes
writers of the scope: `replaceChildSet` holds its child-set lock, and ingest commands hold a per-scope lock" ends
instead: "… `replaceChildSet` holds its child-set lock; other callers hold a lock that covers the scope (Indiana's
per-bill lock, a command's run-level lock)."

`replaceChildSet` is unaffected. Its scope is `[parentColumn]`, and every child table's parent column is a
foreign key (`bill_id`, `vote_id`). Child keys are already validated as non-empty strings.

### 3.3 JSDoc corrections in the loaders (A4, A21)

**`replaceChildSet`, new contract bullet after "Concurrency" (A4):**

> - Isolation: these guarantees assume READ COMMITTED, Postgres's default. There each statement sees every row
>   committed before it starts, including rows a concurrent replacement committed while this call waited for
>   the child-set lock. Under REPEATABLE READ or SERIALIZABLE the transaction's snapshot can predate that wait.
>   The stale-row UPDATE then cannot see the other call's new children, so they stay live beside this call's set
>   (a union, not exactly one set), or a write fails with SQLSTATE 40001. Call it under READ COMMITTED.

**Concurrency tails (A21).** Every sentence that claims "ingest commands avoid that with their per-scope advisory
lock" is false for Indiana today, which has only a per-bill lock. They become one caller contract that makes no
claim about any particular command:

| File | Replace | With |
|---|---|---|
| `upsert-by-source-key.ts` | "Ingest commands avoid the situation entirely: each holds a per-scope advisory lock for its whole run (M1-04's design), so two runs never write the same rows at once." | "Serializing the writers instead (for example with an advisory lock held for the whole run) avoids the situation; the loaders take no such lock themselves." |
| `upsert-by-source-key.ts`, `upsert-by-natural-key.ts` ("How `restored` is known") | "which ingest's per-scope locks guarantee" | "which holds when the caller serializes writers of those keys" |
| `upsert-by-natural-key.ts`, `replace-child-set.ts` | "…; ingest commands avoid that with their per-scope advisory lock (M1-04)." | "…, or serialize them (for example with an advisory lock held for the whole run)." |
| `mark-rows-removed.ts` | see §3.2 | |

Which command holds which lock is recorded once, in schema.md (§1.2 item 1). That text is orchestrator-owned and
is updated when M1-13 R1 lands.

### 3.4 Lock waits with a timeout (A14)

```ts
// advisory-lock.ts (changed)

/** SQLSTATE lock_not_available: a lock wait ran past `lock_timeout`. */
export const LOCK_NOT_AVAILABLE_SQLSTATE = '55P03';

/** How long to wait for an advisory lock, and what the timeout error says. */
export interface AdvisoryLockWait {
  /** A positive integer. Applied as a transaction-local `lock_timeout` around the lock call only. */
  readonly timeoutMillis: number;
  /** What the lock guards, for the message, e.g. 'the migration lock'. */
  readonly lockName: string;
  /** What to do about it, for the message. */
  readonly remedy: string;
}

/**
 * Takes session advisory lock `lockKey` on `client`, waiting at most `wait.timeoutMillis`:
 *   begin; select set_config('lock_timeout', $1, true); select pg_advisory_lock($2); commit
 * The session lock outlives the transaction; the `lock_timeout` setting does not, so the pooled connection
 * keeps its default for everything after. A wait that runs out throws AdvisoryLockTimeoutError, with the
 * 55P03 error as `cause`. On any failure the session may hold an aborted transaction, so the caller destroys
 * the client (`release(true)`). Throws RangeError before any statement for a non-positive or fractional timeout.
 */
export async function acquireSessionAdvisoryLock(
  client: AdvisoryLockClient,
  lockKey: number,
  wait: AdvisoryLockWait,
): Promise<void>;

/** As today, but the lock wait is bounded by `wait`. Unlock and release are unchanged. */
export async function withSessionAdvisoryLock<T>(
  client: AdvisoryLockClient,
  lockKey: number,
  wait: AdvisoryLockWait,
  work: () => Promise<T>,
): Promise<T>;
```

Verified on the dev container (PostgreSQL 17) on 2026-10-03, in-memory locks only, on the `postgres` maintenance
database. One session held `pg_advisory_lock(909090901)`. Another ran `begin; select set_config('lock_timeout',
'300', true); select pg_advisory_lock(909090901)` and got `ERROR: canceling statement due to lock timeout`
(55P03) after 300 ms. After `rollback`, `show lock_timeout` returned `0`.

```ts
// migrations.ts (changed)
/** How long applyMigrations waits for another session's migration run before failing. */
export const DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS = 60_000;

export interface ApplyMigrationsOptions {
  /** Defaults to DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS. Test helpers pass TEST_MIGRATION_LOCK_TIMEOUT_MILLIS. */
  readonly lockTimeoutMillis?: number;
}

/**
 * Unchanged contract, plus: waits at most `lockTimeoutMillis` for MIGRATION_ADVISORY_LOCK_KEY and then fails
 * with AdvisoryLockTimeoutError. The remedy names the query that finds the holder:
 * select pid, application_name, state from pg_stat_activity
 *  where pid in (select pid from pg_locks where locktype = 'advisory' and classid = 0 and objid = 726020001
 *                and objsubid = 1 and granted)   -- a single bigint key: high half in classid, low half in objid
 */
export async function applyMigrations(
  handle: Pick<DatabaseHandle, 'db' | 'pool'>,
  options?: ApplyMigrationsOptions,
): Promise<void>;
```

```ts
// testing/test-database.ts (changed parts)
/**
 * How long a test file waits in beforeAll for the shared test database. This is the long wait in practice:
 * files queue behind each other on this lock, up to one file per Vitest worker ahead.
 */
export const TEST_DATABASE_LOCK_TIMEOUT_MILLIS = 100_000;
/**
 * How long a test file waits for the migration lock. It is short because the file already holds the
 * test-database lock, so only a process outside the suite (a manual `db-migrate` against the test database) can
 * be migrating it.
 */
export const TEST_MIGRATION_LOCK_TIMEOUT_MILLIS = 10_000;
// 3 s connection + 100 s + 10 s = 113 s, under vitest's hookTimeout (120 s) with room for the migration itself.
// A wait that runs out surfaces as AdvisoryLockTimeoutError naming the lock, never as a bare "Hook timed out".
// Today's tolerance is kept: a queued file still gets about as long as the 120 s stopgap gave it.

export interface ConnectTestDatabaseOptions {
  /**
   * The connection string to use instead of TEST_DATABASE_URL. Tests that probe failure modes inject it,
   * so nothing mutates process.env (A18). It is still required to name a `_test` database.
   */
  readonly connectionString?: string;
}

/** Reads and validates TEST_DATABASE_URL from `environment` without connecting. */
export function resolveTestDatabaseConnectionString(
  environment?: Readonly<Record<string, string | undefined>>,   // defaults to process.env
): string;

/** Throws UnsafeTestDatabaseError unless the database name ends with TEST_DATABASE_NAME_SUFFIX. */
export function assertTestDatabaseName(connectionString: string): void;

export async function connectTestDatabase(options?: ConnectTestDatabaseOptions): Promise<TestDatabase>;

export interface TestDatabaseLockOptions {
  /** Defaults to TEST_DATABASE_LOCK_TIMEOUT_MILLIS. */
  readonly timeoutMillis?: number;
  /** `host:port/database`, for the timeout message. */
  readonly databaseDescription: string;
}

/**
 * Takes the test-database lock on a dedicated connection (acquireSessionAdvisoryLock), waiting at most
 * `timeoutMillis`. The remedy says that another test file (a slow one, or another worktree pointed at the same
 * TEST_DATABASE_URL) holds the database, and that each worktree needs its own test database. Returns the
 * release function, as today.
 */
export async function acquireTestDatabaseLock(
  pool: pg.Pool,
  options: TestDatabaseLockOptions,
): Promise<() => Promise<void>>;
```

`useTestDatabase()` keeps its signature. Its `beforeAll` becomes: connect, take the lock (100 s), sweep leftover
delete guards (§3.5), then migrate (10 s lock wait).

### 3.5 Delete guards, one per call (A7b)

```ts
// testing/forbid-deletes.ts (changed)

/**
 * Prefix of every trigger function withDeletesForbidden creates. The rest is 12 random hex characters per
 * call, so nested and concurrent calls never share a function, and dropping one call's function with
 * CASCADE removes only that call's triggers. The trigger on each table carries the function's name (trigger
 * names are per table).
 */
export const FORBID_DELETES_FUNCTION_PREFIX = 'just_us_forbid_deletes_';

/** Matches a guard function name exactly: the prefix plus 12 lowercase hex characters. */
export const FORBID_DELETES_FUNCTION_NAME_PATTERN = /^just_us_forbid_deletes_[0-9a-f]{12}$/;

/**
 * Unchanged signature and error behaviour. Changed: each call installs its own function and triggers (one
 * simple-protocol query, so all of them or none) and drops only its own function afterwards. Calls may nest:
 * the inner call's cleanup leaves the outer guard in place. A crashed run's guard is no longer dropped by the
 * next call. `dropLeftoverDeleteGuards` removes it.
 */
export async function withDeletesForbidden<T>(
  pool: pg.Pool,
  tableNames: ReadonlyArray<string>,
  use: () => Promise<T>,
): Promise<T>;

/**
 * Drops every guard function in the current schema, and through CASCADE its triggers, that a crashed or killed
 * run left behind, and returns how many it dropped. Names come from pg_proc filtered by
 * FORBID_DELETES_FUNCTION_NAME_PATTERN in TypeScript and are quoted with quotePostgresIdentifier before they
 * reach DDL. Call it only while no withDeletesForbidden is active on the database. useTestDatabase calls it in
 * beforeAll, right after taking the test-database lock, when no other file can be using the database.
 */
export async function dropLeftoverDeleteGuards(pool: pg.Pool): Promise<number>;
```

`FORBID_DELETES_TRIGGER_NAME` is removed. Only `forbid-deletes.integration.test.ts` imports it, and it switches
to the prefix. Ingest's isolated databases are created fresh for each file, so they need no sweep.

### 3.6 PG 18 note (A6)

Above `classifyWrittenRow` in `loaders/upsert-outcome.ts`, with one-line pointers ("see TODO(PG18) in
upsert-outcome.ts") at the three pre-reads:

```ts
/*
 * TODO(PG18), noted 2026-10-03. PostgreSQL 18 adds `RETURNING old.*, new.*` to insert … on conflict do update.
 * Switch outcome detection to it when the project moves off PostgreSQL 17 (docker-compose.yml):
 * - `old.id is null` replaces `xmax = 0` (inserted);
 * - `old.removed_at is not null` replaces the three pre-write reads of removed keys (selectRemovedSourceKeys,
 *   selectRemovedNaturalKeys, selectRemovedChildKeys). That makes `restored` exact even without serialized
 *   writers, and saves one round trip per call or chunk.
 * Rows the conflict guard skips are still not returned, so the follow-up SELECT for unchanged rows stays.
 */
```

The same note, one paragraph long and dated, goes into schema.md's loader contract (§1.2 item 7).

### 3.7 Errors: `DbError` on `JustUsError` (A11) and three new classes

```ts
// errors.ts (changed)
import { JustUsError } from '@just-us/shared';

export const DB_ERROR_CODES = {
  configuration: 'DB_CONFIGURATION',
  invalidLoaderArgument: 'DB_INVALID_LOADER_ARGUMENT',
  duplicateKeyInBatch: 'DB_DUPLICATE_KEY_IN_BATCH',
  childParentMismatch: 'DB_CHILD_PARENT_MISMATCH',
  upsertRowMissing: 'DB_UPSERT_ROW_MISSING',
  testDatabaseUnavailable: 'DB_TEST_DATABASE_UNAVAILABLE',
  unsafeTestDatabase: 'DB_UNSAFE_TEST_DATABASE',
  advisoryLockTimeout: 'DB_ADVISORY_LOCK_TIMEOUT',   // new
  resetRefused: 'DB_RESET_REFUSED',                  // new
  scriptUsage: 'DB_SCRIPT_USAGE',                    // new
} as const;
export type DbErrorCode = (typeof DB_ERROR_CODES)[keyof typeof DB_ERROR_CODES];

/** Options every DbError accepts: the underlying cause and log-safe context. */
export interface DbErrorOptions {
  readonly cause?: unknown;
  /** Log-safe detail only: never credentials, connection strings, or addresses. */
  readonly context?: Readonly<Record<string, unknown>>;
}

/**
 * Base class of every error thrown by this package. A JustUsError, so `isJustUsError`, `hasErrorCode`,
 * `serializeError` and every CLI's formatter treat db errors like any other project error. Codes keep their
 * `DB_` prefix.
 */
export class DbError extends JustUsError<DbErrorCode> {
  constructor(code: DbErrorCode, message: string, options?: DbErrorOptions) {
    super({ code, message, cause: options?.cause, context: options?.context });
  }
}
```

Existing subclasses keep their constructors. Those that pass `ErrorOptions` (`{ cause }`) are already compatible
with `DbErrorOptions`. `name`, `code` and `cause` behave exactly as today. `context` is new and defaults to
`{}`.

```ts
/** A lock wait ran past its timeout (SQLSTATE 55P03): another session holds the lock. */
export class AdvisoryLockTimeoutError extends DbError {
  readonly lockKey: number;
  readonly timeoutMillis: number;
  constructor(
    lockKey: number,
    wait: { readonly timeoutMillis: number; readonly lockName: string; readonly remedy: string },
    cause: unknown,
  );
  // message: `Timed out after ${seconds} s waiting for ${lockName} (advisory lock ${lockKey}): ${remedy}`
  // context: { lockKey, timeoutMillis }
}

/** Why db-reset refused a database. */
export const DATABASE_RESET_REFUSAL_REASONS = ['remote-host', 'protected-name'] as const;
export type DatabaseResetRefusalReason = (typeof DATABASE_RESET_REFUSAL_REASONS)[number];

/** db-reset refused a database before running any statement (§3.9). */
export class DatabaseResetRefusedError extends DbError {
  readonly reason: DatabaseResetRefusalReason;
  /** `host:port/database`, never credentials. */
  readonly databaseDescription: string;
  constructor(reason: DatabaseResetRefusalReason, variable: string, databaseDescription: string);
}

/** A script was called with arguments it does not accept. The message ends with the usage line. */
export class ScriptUsageError extends DbError {
  constructor(problem: string, usage: string);
}
```

```ts
// run-script.ts (changed)
/**
 * Formats a script failure for stderr: any JustUsError (DbError, EnvValidationError, …) as `CODE: message`;
 * an AggregateError as its message followed by each cause, numbered and indented (recursively); anything else
 * as Node prints it, with its stack and cause chain.
 */
export function formatScriptError(error: unknown): string;   // `instanceof DbError` → `isJustUsError(error)`
```

### 3.8 Database-name decoding that matches node-postgres (A5)

`pg` 8.23 parses connection strings with `pg-connection-string` 2.14 (`node_modules/pg-connection-string/index.js`).
When the string contains a space or a malformed percent-escape **anywhere** (pattern
`/ |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i`), it first re-encodes the whole string:
`encodeURI(str).replace(/%25(\d\d)/g, '%$1')`. A valid escape containing a hex letter elsewhere, such as `%2D`
in the database name, is double-encoded by that step and then decoded only once, so it survives literally. A
probe on this machine (`new pg.Client({ connectionString }).database`, no connection made) returned:

| Connection string | `pg` connects to | `parseDatabaseConnectionString` today |
|---|---|---|
| `postgres://u:p@localhost:5433/just%2Dus` | `just-us` | `just-us` |
| `postgres://u:pa%ss@localhost:5433/just%2Dus` | `just%2Dus` | `just-us` (wrong database) |
| `postgres://u:p w@localhost:5433/just%2Dus` | `just%2Dus` | `just-us` (wrong database) |
| `postgres://u:pa%zz@localhost:5433/a%20b` | `a b` | `a b` |

```ts
// database-admin.ts (changed parts)

/** What makes pg-connection-string re-encode a whole connection string before parsing it. */
const NODE_POSTGRES_REENCODE_TRIGGER = / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i;
/** After `encodeURI`, pg-connection-string restores `%25dd` to `%dd` for two decimal digits only. */
const NODE_POSTGRES_RESTORED_ESCAPE = /%25(\d\d)/g;

/**
 * The string pg-connection-string actually parses: unchanged unless it contains a space or a malformed
 * percent-escape anywhere, in which case the whole string is re-encoded exactly as the driver does. Every part
 * the admin helpers derive (database name, host, port, maintenance string) is taken from this string, so they
 * administer the database the driver connects to.
 */
export function reencodeLikeNodePostgres(connectionString: string): string;

export interface ParsedDatabaseConnectionString {
  readonly databaseName: string;
  readonly maintenanceConnectionString: string;   // built from the re-encoded URL; pg parses it to the same credentials
  readonly description: string;
  readonly identity: string;
  /** The server host as node-postgres resolves it: loopback spellings are 'localhost'; a socket directory stays a path. */
  readonly host: string;
  /** True for 'localhost' (any loopback spelling: localhost, 127.0.0.1, ::1, [::1]) and Unix-socket directories. */
  readonly isLocalServer: boolean;
}
```

A malformed escape *in the database name itself* stays rejected with `DatabaseConfigurationError`, as today.
The check runs on the original string's path. `pg` would connect to a database literally named with the `%`;
failing fast on such a name is deliberate, so the parity table in the tests excludes that case. The re-encoded
maintenance string has no space and no malformed escape, so `pg` does not re-encode it again and decodes the same
user and password the original yields. A test pins this.

### 3.9 `db-reset` guard (A12)

```ts
// reset-guard.ts (new, pure)

/** The only argument db-reset accepts. */
export const RESET_REMOTE_FLAG = '--i-know-this-is-remote';
export const RESET_USAGE = `Usage: just db-reset [${RESET_REMOTE_FLAG}]`;
/**
 * A database whose name ends with this is never reset, local or remote, flag or not. The production stand-in
 * `justus_production` lives on the local server, where the host guard cannot protect it (§10 Q4).
 */
export const PROTECTED_DATABASE_NAME_SUFFIX = '_production';

export interface ResetArguments {
  /** True only when RESET_REMOTE_FLAG was passed. */
  readonly allowRemote: boolean;
}

/**
 * `[]` → `{ allowRemote: false }`; `[RESET_REMOTE_FLAG]` → `{ allowRemote: true }`. Anything else (another
 * word, the flag twice) throws ScriptUsageError with RESET_USAGE. Plain parsing: one literal flag, and zod is
 * not a dependency of @just-us/db (§9).
 */
export function parseResetArguments(argv: ReadonlyArray<string>): ResetArguments;

/**
 * Throws DatabaseResetRefusedError, before any statement:
 * - 'protected-name' when `database.databaseName` ends with PROTECTED_DATABASE_NAME_SUFFIX (no override);
 * - 'remote-host' when `!database.isLocalServer && !resetArguments.allowRemote`.
 * Messages name the variable and the credential-free description, for example:
 *   DB_RESET_REFUSED: Refusing to reset DATABASE_URL (db.example.com:5432/justus): it is not on this machine.
 *   db-reset only resets local databases (localhost, 127.0.0.1, ::1, or a Unix socket); pass
 *   --i-know-this-is-remote to reset a remote one.
 *   DB_RESET_REFUSED: Refusing to reset DATABASE_URL (localhost:5433/justus_production): databases named
 *   *_production are never reset. Drop it by hand if you really mean to.
 */
export function assertDatabaseResettable(
  database: ParsedDatabaseConnectionString,
  variable: 'DATABASE_URL' | 'TEST_DATABASE_URL',
  resetArguments: ResetArguments,
): void;
```

### 3.10 Throwaway test databases (A20)

```ts
// throwaway-databases.ts (new, pure)

/** Random bytes in a throwaway database name: 12 lowercase hex characters. */
export const THROWAWAY_DATABASE_RANDOM_BYTES = 6;

/**
 * `<test database>_fresh_<12 hex>`: the name withFreshDatabase and the scripts acceptance test give their
 * databases. `randomHex` is injected so the builder stays pure (RangeError unless 12 lowercase hex).
 */
export function buildFreshDatabaseName(testDatabaseName: string, randomHex: string): string;

/**
 * True for exactly the shapes the test helpers create, and nothing else:
 * - `^.+_test_fresh_[0-9a-f]{12}$`   withFreshDatabase (its base always ends in `_test`);
 * - `^.+_ingest_[0-9a-f]{12}_test$`  @just-us/ingest's useIsolatedTestDatabase.
 * Both are anchored and end in random hex, so no dev, test, or production database matches.
 */
export function isThrowawayDatabaseName(databaseName: string): boolean;

/** Which throwaway databases to drop (no sessions) and which to leave (in use). */
export interface ThrowawayCleanupPlan {
  readonly drop: ReadonlyArray<string>;
  readonly inUse: ReadonlyArray<string>;
}

/** Sorted by name; databases that are not throwaway are in neither list. DatabaseSessionCount is database-admin's. */
export function planThrowawayCleanup(databases: ReadonlyArray<DatabaseSessionCount>): ThrowawayCleanupPlan;
```

```ts
// testing/fresh-database.ts (changed parts)
/** TEST_DATABASE_URL pointed at a new fresh name on the same server (buildFreshDatabaseName). */
export function buildFreshDatabaseConnectionString(baseConnectionString: string): string;
// withFreshDatabase is unchanged except that it names its database through this builder.
```

```ts
// database-admin.ts (new I/O helpers beside dropDatabase and recreateDatabase)

/** One database on the server and how many sessions are connected to it. */
export interface DatabaseSessionCount {
  readonly name: string;
  readonly sessions: number;
}

/**
 * Every non-template database on the server of `connectionString` and how many sessions are connected to it
 * (pg_database left join pg_stat_activity), sorted by name. Runs through the maintenance database.
 */
export async function listDatabaseSessionCounts(
  connectionString: string,
): Promise<ReadonlyArray<DatabaseSessionCount>>;

/** What dropDatabaseIfIdle did. */
export const IDLE_DROP_OUTCOMES = ['dropped', 'in-use'] as const;
export type IdleDropOutcome = (typeof IDLE_DROP_OUTCOMES)[number];

/**
 * `drop database if exists <name>` on the server of `connectionString`, **without** FORCE: a database that gained
 * a session is refused by Postgres (SQLSTATE 55006), which is reported as 'in-use', not thrown. Any other error
 * propagates. Unlike dropDatabase, it never terminates a session.
 */
export async function dropDatabaseIfIdle(
  connectionString: string,
  databaseName: string,
): Promise<IdleDropOutcome>;
```

`clean-test-databases.ts` is a script, not an export. Its flow is in §4.7. It accepts `--dry-run`, which lists
what it would drop and drops nothing. Any other argument throws `ScriptUsageError`.

### 3.11 Lock-contention helper (A3)

No signature change. **Contract change** for `runWritersBehindLocks`:

> Every holder transaction already open is committed (released) before the helper closes its connections, on
> every exit path: a later lock stage that throws, a writer connection or `pg_backend_pid()` read that fails,
> or a choreography failure. The first error is rethrown at once. If releasing a holder also fails, both are
> thrown as an AggregateError, the original first, as `withSessionAdvisoryLock` does.

The bug, concretely: a stage that throws rejects inside the `for (const takeLocks of options.lockStages)` loop.
The outer `finally` then calls `pool.end()` on every handle. But the earlier holders' transactions are still
awaiting `releaseRequested.fired`, which is never fired, so their clients are never released and `pool.end()`
waits forever. The test hangs until Vitest's timeout and the stage's error is lost. The fix moves the holders
list out of the inner block, and the outer `finally` settles `holder.release()` for every holder before it
closes the handles.

### 3.12 Scripts on `loadEnv()` (A11)

```ts
// migrate.ts, seed.ts: the connection string comes from loadEnv() and is revealed only where it is used.
async function main(): Promise<void> {
  const env = loadEnv();                              // EnvValidationError names every bad variable
  const connectionString = env.DATABASE_URL.reveal(); // Secret<'DATABASE_URL'>
  const handle = createDatabase({ connectionString, maxConnections: 2 });
  // … unchanged
}

// reset.ts
async function main(): Promise<void> {
  const resetArguments = parseResetArguments(process.argv.slice(2)); // usage problems before anything else
  const env = loadEnv();
  if (env.TEST_DATABASE_URL === undefined) {
    throw new DatabaseConfigurationError(
      'TEST_DATABASE_URL is not set: db-reset recreates the test database too. Copy .env.example to .env (just loads it).',
    );
  }
  // parse both, refuse the same database (as today), assertDatabaseResettable for both, then reset both.
}
```

`environment.ts` (`readRequiredEnvironmentVariable`) has no other user and is deleted. The test helpers keep
reading `TEST_DATABASE_URL` directly, because `loadEnv()` would also demand `DATABASE_URL`, which tests do not
need. Their reader takes an injectable `environment` (§3.4).

### 3.13 `INDIANA_STATE_FIPS` (A19)

```ts
// seed/index.ts and index.ts: add to the existing seed re-exports
export { INDIANA_STATE_FIPS } from './indiana-districts.js';   // '18'
```

Geo deletes its local constant (`indiana-district-index.ts:13-18`) and imports the db one in
`resolve-districts.ts`. Its drift test (`indiana-district-index.test.ts:40-47`) moves to
`packages/db/src/seed/indiana-state-fips.test.ts`, where it asserts the value is `'18'` and that every seeded GEOID
starts with it.

### 3.14 Recipes (A12, A13, A20)

```just
# Typecheck, lint, check migrations, test. main must always pass this.
check: typecheck lint db-check-migrations test

# The migrations folder db-check-migrations compares with the schema (relative to packages/db)
drizzle_migrations := "drizzle"

# Fail when the Drizzle schema and the committed migrations disagree (drizzle-kit generate would write a migration)
db-check-migrations:
    #!/usr/bin/env bash
    set -euo pipefail
    cd packages/db
    # drizzle-kit prefixes --out with ./, so the scratch copy must be a relative path. The PID keeps
    # concurrent runs in one checkout apart. Git-ignored, and removed on every exit.
    scratch=".drizzle-check-$$"
    log="$(mktemp)"
    trap 'rm -rf "$scratch" "$log"' EXIT
    cp -R "{{drizzle_migrations}}" "$scratch"
    # CLI flags instead of drizzle.config.ts, so the output goes to the scratch copy. stdin is /dev/null,
    # so an ambiguous rename fails instead of waiting for an answer.
    if ! npx drizzle-kit generate --dialect postgresql --schema ./src/schema/index.ts --out "./$scratch" </dev/null >"$log" 2>&1; then
      cat "$log" >&2
      echo "db-check-migrations: drizzle-kit generate failed; run 'just db-generate' to see it interactively." >&2
      exit 1
    fi
    if ! diff -r "{{drizzle_migrations}}" "$scratch" >/dev/null; then
      echo "db-check-migrations: the Drizzle schema and the committed migrations disagree. drizzle-kit generate would write:" >&2
      diff -r "{{drizzle_migrations}}" "$scratch" >&2 || true
      echo "Run 'just db-generate' and commit the migration, or revert the schema change." >&2
      exit 1
    fi

# Drop and recreate dev + test databases, then migrate both. Local servers only unless --i-know-this-is-remote
db-reset *ARGS:
    {{node_ts}} packages/db/src/reset.ts "$@"

# Drop throwaway test databases that killed test runs left behind (idle ones only); --dry-run lists them
db-clean-test *ARGS:
    {{node_ts}} packages/db/src/clean-test-databases.ts "$@"
```

`.gitignore` gains `packages/db/.drizzle-check-*/`. Biome reads `.gitignore`, and `tsc` and Vitest only look under
`src/`. The recipe was dry-run on `main` on 2026-10-03: "No schema changes, nothing to migrate", and `diff`
was empty. With the latest migration removed from a scratch copy, `generate` wrote `0002_*.sql` plus a snapshot and
changed the journal, and `diff` exited 1. An absolute `--out` fails with ENOENT on `.//var/…`, which is why the
scratch path is relative.

`db-reset` switches from `npm run -w @just-us/db reset` to `{{node_ts}}`, as `ingest` and `lookup` already do,
so arguments reach the script and the recipe tests can swap the runner (`just --set node_ts …`). `reset.ts`
does not depend on the working directory, because `MIGRATIONS_FOLDER` is resolved from `import.meta.url`.

## 4. Data flow

### 4.1 An insert-only upsert on a non-removable table (A1)

`insertBillIfAbsent(tx, row)` → `upsertBySourceKey(tx, bills, [row], { managedColumns: [] })`:
1. `resolveManagedColumns` → `[]`. `buildConflictUpdate` takes the insert-only, non-removable branch, and
   `selectInsertOnlyPlaceholder(bills, [source, sourceId])` returns `updatedAt`.
2. SQL: `insert into bills (…) values (…) on conflict (source, source_id) do update set updated_at =
   "bills"."updated_at" where false returning id, source, source_id, (xmax = 0)`.
3. On conflict, Postgres locks the stored row FOR NO KEY UPDATE (`updated_at` is in no unique index), evaluates
   `false`, writes nothing and returns nothing. The follow-up SELECT finds the row (unchanged).
4. Another transaction that inserts `bill_actions` for that bill now passes its foreign-key check (FOR KEY SHARE)
   at once instead of waiting for step 1's transaction to end.

The managed path is unchanged: `set` = managed columns + `updated_at = now()`. The lock is FOR UPDATE only when a
managed column is a key column (`slug`, district seat columns).

### 4.2 `markRowsRemoved` (A7a, A7d)

1. `assertRemovableTable(table)` (unchanged).
2. `buildScopeConditions`: every scope column belongs to `table`, and every value is present (unchanged).
3. **New:** `assertScopeNamesParent(table, scope)`. The set of `table`'s foreign-key columns comes from
   `getTableConfig(table).foreignKeys[*].reference().columns`, and some scope column must be in it.
4. `findColumnEntry(table, keyColumn)` (unchanged).
5. **New:** `assertKeepKeysAreKeys(tableName, keepKeys)`.
6. The UPDATE (unchanged).

Steps 1 to 5 run before any statement. The untouchable executor proves this (§8.2).

### 4.3 `withDeletesForbidden`, nesting, and leftovers (A7b)

1. `name = FORBID_DELETES_FUNCTION_PREFIX + randomBytes(6).toString('hex')`.
2. One simple-protocol query creates `function <name>()` and `trigger <name> before delete on <table> for each
   statement` for each table. There is no preliminary DROP, because a shared name no longer exists.
3. Run `use`. Then `drop function if exists <name>() cascade`, which removes this call's triggers only. The
   error-combination rules are unchanged.
4. Nested call: the inner call creates `<name2>` and its triggers, and its cleanup drops only `<name2>`. The outer
   triggers keep firing until the outer cleanup.
5. A killed process leaves `<name>` and its triggers in the database. The next file that opens the shared test
   database calls `dropLeftoverDeleteGuards` in `useTestDatabase`'s `beforeAll` after taking the file lock, when
   no other file can be inside a guard there. Ingest's per-file databases are dropped whole (and swept by §4.7).

### 4.4 `useTestDatabase` start-up (A14, A7b)

1. `connectTestDatabase()`: resolve and validate `TEST_DATABASE_URL`, round trip within 3 s, or
   `TestDatabaseUnavailableError` (unchanged).
2. `acquireTestDatabaseLock(pool, { databaseDescription })`: `begin; set_config('lock_timeout', '100000', true);
   pg_advisory_lock(726020002); commit`. After 100 s it throws `AdvisoryLockTimeoutError` ("Timed out after 100 s
   waiting for the test-database lock (advisory lock 726020002) on localhost:5433/justus_test: another test file
   holds it (a slow suite, or another worktree using the same TEST_DATABASE_URL); give each worktree its own
   test database").
3. `dropLeftoverDeleteGuards(pool)`.
4. `applyMigrations(handle, { lockTimeoutMillis: 10_000 })`. After 10 s it throws `AdvisoryLockTimeoutError`
   for the migration lock.
5. `beforeEach` truncates and `afterAll` releases and closes (unchanged).

Worst case: 3 s + 100 s + 10 s = 113 s, under the 120 s `hookTimeout`. So the error that surfaces is the one that
names the lock. The conformance suite, which used to hold the file lock for about 24 s, now holds it only while
it takes its catalog snapshot (§8.2), which shortens every other file's wait.

### 4.5 `just db-migrate` and `just db-seed` (A11)

`loadEnv()` validates the whole environment and fails with `ENV_INVALID: Invalid environment (1 problem). Copy
.env.example to .env and fill in:\n  - DATABASE_URL: missing`. Otherwise
`createDatabase({ connectionString: env.DATABASE_URL.reveal() })`. Migrate waits at most 60 s for the migration
lock, then applies and reports `Migrations applied to localhost:5433/justus`. Exit codes are as today: 0, or 1
through `runScript`.

### 4.6 `just db-reset [--i-know-this-is-remote]` (A12)

1. `parseResetArguments(argv)`. Anything but nothing or the flag throws `DB_SCRIPT_USAGE: … Usage: just
   db-reset [--i-know-this-is-remote]` (exit 1).
2. `loadEnv()`. `TEST_DATABASE_URL` is required here.
3. Parse both URLs. Same database → `DB_CONFIGURATION` (unchanged).
4. `assertDatabaseResettable` for DATABASE_URL, then TEST_DATABASE_URL: protected name first (no override), then
   the host. Each refusal is `DB_RESET_REFUSED` and exits 1.
5. Only then: drop/create and migrate each, as today.

No statement runs before step 5. The guard tests use an unresolvable `.invalid` host and assert the refusal
message: no connection is attempted and no database is touched (§8.2).

### 4.7 `just db-clean-test [--dry-run]` (A20)

1. Parse argv: nothing, or `--dry-run`.
2. `loadEnv()`. `TEST_DATABASE_URL` is required and picks the server.
3. `listDatabaseSessionCounts(testUrl)` runs through the server's maintenance database:
   `select d.datname as name, count(a.pid)::int as sessions from pg_database d left join pg_stat_activity a on
   a.datname = d.datname where not d.datistemplate group by d.datname order by d.datname`.
4. `planThrowawayCleanup(rows)` → `{ drop, inUse }`.
5. With `--dry-run`, print both lists and stop. Otherwise call `dropDatabaseIfIdle(testUrl, name)` for each name
   in `drop`, one at a time. It runs `drop database if exists <quoted>` **without** FORCE. If a session connected
   in between, Postgres refuses with 55006 (`object_in_use`), and the database is reported as in use (an
   expected outcome) while the loop continues. Any other error propagates (exit 1).
6. Print `Dropped N throwaway test databases: …; left M in use: …` on stderr. Exit 0.

The match is server-wide by shape, not tied to the configured test database's name, so leftovers from deleted
worktrees (`justus_m1_04_ingest_<hex>_test`) are found too. Run it when no suite is running. A database whose pool
went idle for more than 10 s (pg.Pool's idle timeout) shows no session, and a running suite would lose it.

### 4.8 `just check` (A13)

`typecheck` → `lint` → `db-check-migrations` (about 3 s: copy `drizzle/`, `drizzle-kit generate --out` the
copy, `diff -r`) → `test`. A schema change without a committed migration fails before the test suite starts and
prints the files `generate` would have written. The scratch copy is removed on every exit.

### 4.9 Write policy: `legislators`, `legislator_identifiers`, `terms` (A17)

This is the text for schema.md (§1.2 item 4) and the JSDoc on `legislatorIdentifiers` and `terms` in
`schema/people.ts`. It records what M1-04, M1-05 and M1-06 already do, as the rule for later ingest cards.

1. **All or nothing per legislator.** A legislator's row, its identifiers and its terms from one load are written
   in one transaction: one per member (M1-04) or one per roster (M1-06). A reader never sees a legislator without
   the identifiers and terms of the same load, and a failure leaves the previous state whole. Deactivation
   (`is_active = false`) and closing that legislator's open terms share one transaction too. Legislators are
   never deleted.
2. **Identifiers are upserted, never removed.** Writes go through
   `upsertByNaturalKey(legislator_identifiers, { conflictTarget: [legislatorId, scheme], managedColumns:
   ['value'] })`. The table has no `removed_at`, and no writer deletes from it. A `(scheme, value)` held by another
   legislator is never moved silently. The writer either fails the item (M1-04 `assertIdentifiersFree`) or plans
   around the pair and counts it `failed` with kind `identifier-conflict` (M1-05). The unique violation is never
   used as control flow.
3. **Terms are reconciled within the writer's own source.** `terms` is removable. A writer marks only its own
   rows, with `markRowsRemoved` scoped by `terms.legislatorId` (the required foreign-key column) and
   `terms.sourceRef` (its source, e.g. `congress:119`, `openstates:current_role`). Then it upserts the kept terms on
   `(legislator_id, district_id, start_on)`, which restores a returning term with the same id. A seat that ends
   is closed with `end_on`. Removal is only for terms that vanished from their source (corrections).
4. **Serialization.** Writers of the same legislators run under one run-level advisory lock. The federal members
   step and the crosswalk both write federal identifiers, and both run inside `ingest federal`'s single lock, so
   they never interleave. Indiana's people step gets the same protection from M1-13's R1. Until then it relies on
   its single roster transaction.

### 4.10 Session-date ownership (A16; the recommendation in §10 Q2)

The behaviour is already on `main`. It is recorded here as the policy:

| Writer | `start_on` / `end_on` |
|---|---|
| Seed (`seedAll`, `SEEDED_LEGISLATIVE_SESSIONS`) | Managed. Seeded dates are researched and git-tracked, and a re-seed restores them. Correct a date by editing the seed and re-seeding. |
| Indiana ingest (`load-sessions.ts`) | Fills a date only while it is null (`coalesce`). Open States' own dates stay in `raw`. Pinned by `load-sessions.acceptance.integration.test.ts:38` (F7). |
| Federal ingest (`ensureCongressSession`) | Manages the computed 20th-Amendment dates, which equal the seed for the 119th (`congress-session.ts`). Re-asserting computed facts is harmless. |

New JSDoc on `seedAll` and `SEEDED_LEGISLATIVE_SESSIONS` states the first row. One new seed integration test pins
"a re-seed restores the seeded 2026 dates after they were overwritten" (§8.2). A follow-up the orchestrator may
file, outside M1-09: seed the 2027 session before Organization Day (2026-11-17), with the statutory
adjournment deadline (2027-04-29) as `end_on` until the real sine die is known. That follows the 2026 row's
convention.

### 4.11 Lock-contention failure path (A3)

1. Stage 1's holder locks its rows. Stage 2's `takeLocks` throws.
2. `holdLocksUntilReleased` rejects for stage 2. Its transaction has already rolled back, and its client is back
   in its pool.
3. The outer `finally` settles `release()` for every holder taken so far (stage 1 commits), then closes every
   handle. `pool.end()` returns because no client is checked out.
4. The helper rejects with stage 2's error within milliseconds, not after Vitest's 60 s test timeout.

## 5. Error taxonomy

Every error below is thrown, extends `DbError`, and therefore is a `JustUsError` with a stable `code`. The scripts
print `CODE: message` and exit 1. Expected outcomes are values, not exceptions: a throwaway database found in use,
and an insert-only conflict that writes nothing.

| Situation | Kind | Class / code | When |
|---|---|---|---|
| `markRowsRemoved` scope without a foreign-key column | programmer error, thrown | `InvalidLoaderArgumentError` / `DB_INVALID_LOADER_ARGUMENT` | before any statement |
| `keepKeys` element null, undefined, non-string or empty | programmer error, thrown | `InvalidLoaderArgumentError` / `DB_INVALID_LOADER_ARGUMENT` | before any statement |
| Lock wait ran past its timeout (migration lock, test-database lock) | operational, thrown | `AdvisoryLockTimeoutError` / `DB_ADVISORY_LOCK_TIMEOUT` (cause: pg 55P03) | after `timeoutMillis` |
| Lock timeout not a positive integer | programmer error, thrown | `RangeError` | before any statement |
| `db-reset` on a non-local host without the flag | refusal, thrown | `DatabaseResetRefusedError` (`reason: 'remote-host'`) / `DB_RESET_REFUSED` | before any statement |
| `db-reset` on a `*_production` database | refusal, thrown | `DatabaseResetRefusedError` (`reason: 'protected-name'`) / `DB_RESET_REFUSED` | before any statement |
| `db-reset` or `db-clean-test` with an unknown argument | usage, thrown | `ScriptUsageError` / `DB_SCRIPT_USAGE` | before env is read |
| `TEST_DATABASE_URL` unset for `db-reset` or `db-clean-test` | configuration, thrown | `DatabaseConfigurationError` / `DB_CONFIGURATION` | after `loadEnv()` |
| Any variable invalid or missing (`DATABASE_URL` unset, malformed URL) | configuration, thrown by shared | `EnvValidationError` / `ENV_INVALID` | `loadEnv()` |
| Malformed percent-escape in the database name | configuration, thrown | `DatabaseConfigurationError` / `DB_CONFIGURATION` | parse (unchanged) |
| Throwaway database gained a session before its DROP (55006) | expected outcome | reported "in use", not thrown | `db-clean-test` |
| Any other DROP failure in `db-clean-test` | operational, thrown | the pg error (Drizzle-free `pg` call) | `db-clean-test` |
| `drizzle-kit generate` would write a migration | check failure | recipe exit 1 with the would-be files | `just check` |
| A later lock stage throws in `runWritersBehindLocks` | test-helper error | the stage's own error, unchanged, rethrown at once | test time |

Nothing is swallowed. The unlock and release paths keep `withSessionAdvisoryLock`'s rule: the work's error first,
then an `AggregateError` if cleanup fails too. `dropLeftoverDeleteGuards` propagates any error, because a guard
that cannot be dropped would break later tests.

## 6. Idempotency, rate limits, and retries

- **No data path changes.** Loader writes, outcomes and ordering are identical. Only the row-lock mode of
  insert-only conflicts weakens, from FOR UPDATE to FOR NO KEY UPDATE. Re-running any ingest is still a no-op.
- **Validation is pure.** The new `markRowsRemoved` checks read only the Drizzle schema. Every current caller
  passes them (§1.3).
- **`db-check-migrations`** writes only inside its scratch copy, which the trap removes, and it is repeatable.
- **`db-clean-test`** is idempotent (`drop database if exists`). A second run finds nothing to drop. It never
  uses FORCE, so it can never terminate a live session.
- **`db-reset`** keeps today's semantics behind the guard. A refused run changes nothing.
- **`withDeletesForbidden`** leaves no objects behind on success or failure. A killed run's leftovers are
  removed by the next `useTestDatabase` start or by dropping the database.
- **Lock timeouts are not retried.** A wait that runs out means another session has held the lock longer than a
  whole hook budget, so retrying would hide the problem. The error names the lock and the remedy.
- **Rate limits:** none. No HTTP in this card.

## 7. Configuration

**Environment** (through `loadEnv()`; no new variables):

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | `db-migrate`, `db-seed`, `db-reset` | `Secret<'DATABASE_URL'>`, revealed only for `createDatabase` and the admin helpers |
| `TEST_DATABASE_URL` | `db-reset` (required), `db-clean-test` (required, picks the server), test helpers | the test helpers read it directly; injectable (§3.4) |

**Flags:**

| Recipe | Flag | Default | Effect |
|---|---|---|---|
| `just db-reset` | `--i-know-this-is-remote` | off | allows a non-local host; never allows a `*_production` name |
| `just db-clean-test` | `--dry-run` | off | lists what would be dropped and what is in use; drops nothing |

**Constants** (exported, not configurable at run time):

| Constant | Value | Where |
|---|---|---|
| `DEFAULT_MIGRATION_LOCK_TIMEOUT_MILLIS` | 60 000 | `migrations.ts` (scripts) |
| `TEST_DATABASE_LOCK_TIMEOUT_MILLIS` | 100 000 | `testing/test-database.ts` |
| `TEST_MIGRATION_LOCK_TIMEOUT_MILLIS` | 10 000 | `testing/test-database.ts` |
| `PROTECTED_DATABASE_NAME_SUFFIX` | `'_production'` | `reset-guard.ts` |
| `THROWAWAY_DATABASE_RANDOM_BYTES` | 6 (12 hex) | `throwaway-databases.ts` |
| `FORBID_DELETES_FUNCTION_PREFIX` | `'just_us_forbid_deletes_'` | `testing/forbid-deletes.ts` |
| justfile `drizzle_migrations` | `"drizzle"` | `justfile` (a test seam: `just --set drizzle_migrations <dir>`) |

`vitest.config.ts` keeps `hookTimeout: 120_000`. Its comment changes from "stopgap (see kanban M1-09)" to:
"must exceed TEST_DATABASE_LOCK_TIMEOUT_MILLIS + TEST_MIGRATION_LOCK_TIMEOUT_MILLIS + the connection timeout
(113 s) plus the migration itself, so a stuck lock wait fails with the error that names the lock. Raise them
together".

## 8. Test plan

Integration tests run only against the isolated test database (`TEST_DATABASE_URL`, a `_test` name) or
throwaway databases beside it. No test touches `justus`, and no test ever touches `justus_production`: the
protected-name test uses a non-existent local name ending in `_production` (§8.2.6).

### 8.1 Acceptance criteria → tests

Items are numbered in card order (A1 = card line 19, … A22 = card line 43).

| # | Card item (short) | Approach | Tests (U = unit, I = integration, P = child process, R = review check) |
|---|---|---|---|
| A1 | Insert-only placeholder outside every unique constraint; document `slug` | §3.1 | U `conflict-update.test.ts` (placeholder per table, self-assignment); U `unique-key-columns.test.ts` (key columns of every table; `updated_at` never a key; all-key tables unreferenced); I `insert-only-lock-strength.integration.test.ts` cases 1–3 (FOR KEY SHARE NOWAIT succeeds beside an insert-only conflict; fails beside a managed `slug`); R JSDoc "Row locks" |
| A2 | Indiana takes a per-scope lock or retries | Request R1 to M1-13 (§1.3) | M1-13's test (lock held → exit 1, no run row); R loader JSDoc caller contract (§3.3) |
| A3 | Lock-contention releases earlier holders when a later stage throws | §3.11 | I `lock-contention.integration.test.ts` "a failing later stage surfaces at once and frees earlier holders" |
| A4 | `replaceChildSet` JSDoc: READ COMMITTED only | §3.3 | R JSDoc bullet "Isolation" |
| A5 | Database-name decoding matches `pg` with a malformed `%` or space elsewhere | §3.8 | U `database-admin.test.ts` parity table against `new pg.Client(...)` (no connection); maintenance string keeps credentials |
| A6 | PG 18 note | §3.6 | R `TODO(PG18), noted 2026-10-03` in `upsert-outcome.ts`; schema.md note |
| A7a | Validate `keepKeys` elements | §3.2 | U `mark-rows-removed.validation.test.ts` (null, undefined, number, '' each rejected before any statement) |
| A7b | One trigger function per `withDeletesForbidden` call | §3.5 | I `forbid-deletes.integration.test.ts` (nested on other and same tables keeps the outer guard; no leftovers after; `dropLeftoverDeleteGuards` clears a simulated crash) |
| A7c | Foreign-key walk pins the removable-parent edges | §8.2.3 | U `removable-table.test.ts` |
| A7d | `markRowsRemoved` scope needs a foreign-key column | §3.2 | U `mark-rows-removed.validation.test.ts` (scope `[votes.source]` rejected; `[votes.source, votes.sessionId]` passes validation); I existing suites still green with FK scopes (§8.3) |
| A7e | Convention guard allows `Map`/`Set` `.delete(` | §8.2.4 | U `soft-delete-convention.acceptance.test.ts` scanner cases + the scan itself |
| A8 | (recorded) summaries stay attached | — | none; see A15 |
| A9 | Placeholder item applies only to non-removable tables | §3.1 | U `conflict-update.test.ts` removable branch unchanged; I `insert-only-lock-strength` case 4 (removable insert-only → FOR NO KEY UPDATE) |
| A10 | M1-06 tests prove another bill's votes untouched | already met | I `ingest/src/indiana/load/load-bill-bundle.integration.test.ts:164` and `load-bill-bundle.acceptance.integration.test.ts:270` (both on `main`); A7d adds the db-level guard |
| A11 | Scripts adopt `loadEnv()` and the shared error base | §3.7, §3.12 | U `errors.test.ts` (every DbError is a JustUsError; `hasErrorCode`); U `run-script.test.ts` (`ENV_INVALID: …`); P `migration-and-scripts…` (migrate without DATABASE_URL → exit 1, `ENV_INVALID`, `DATABASE_URL: missing`) |
| A12 | `db-reset` refuses a non-local host unless `--i-know-this-is-remote` | §3.9 | U `reset-guard.test.ts`; U `database-admin.test.ts` (`isLocalServer` table); P `migration-and-scripts…` (remote refused before any connection; the flag lets it through to a connection error; `*_production` refused even with the flag); P `justfile-db-recipes…` (argv forwarding) |
| A13 | `just check` asserts drizzle-kit zero diff | §3.14 | P `tools/justfile-db-recipes.acceptance.integration.test.ts` (check depends on it; green on the repo; a copy missing the latest migration fails with the would-be files; no scratch left behind) |
| A14 | Explicit lock timeouts with a clear error; cheaper conformance suite | §3.4, §8.2.8 | U `advisory-lock.test.ts`; I `advisory-lock.integration.test.ts` (times out; `lock_timeout` does not leak); I `test-database.integration.test.ts` (test lock and migration lock time out with named errors); R conformance suite takes one snapshot, no `useTestDatabase` |
| A15 | Decision: summaries and a dropped version | §10 Q1 | R; the foreign-key walk pins `summaries.bill_version_id → bill_versions` as an edge readers must filter |
| A16 | Decision: session-date ownership | §4.10, §10 Q2 | I existing `load-sessions.acceptance.integration.test.ts:38`; I new `seed.integration.test.ts` "a re-seed restores the seeded 2026 dates" |
| A17 | Write policy for `terms`/`legislator_identifiers` | §4.9 | R schema.md subsection and JSDoc on both tables |
| A18 | No `process.env` mutation in the scripts test | §3.4 | I `migration-and-scripts…` port-1 case injects the string; U `no-env-mutation.test.ts` (no db test file assigns or deletes `process.env` keys) |
| A19 | Export `INDIANA_STATE_FIPS`; remove geo's copy | §3.13 | U `seed/indiana-state-fips.test.ts`; existing geo resolution tests stay green; R `rg "INDIANA_STATE_FIPS = " packages/geo` is empty |
| A20 | Clean up throwaway test databases from killed runs | §3.10, §4.7 | U `throwaway-databases.test.ts`; I `database-admin.integration…` (`dropDatabaseIfIdle` drops an idle throwaway and reports one held open as in use); P `clean-test-databases --dry-run` lists this test's idle throwaway and drops nothing |
| A21 | Decide the Indiana run-level lock; correct the JSDoc | §10 Q3, §3.3, R1 | R JSDoc (no "per-scope lock" claim remains: `rg -n "per-scope" packages/db/src` empty); M1-13's R1 test |
| A22 | Exact-scope abandonment; fix the store JSDoc | Request R2 to M1-13 | M1-13's tests (exact vs family; prefix without ':' rejected) |

### 8.2 New tests

**8.2.1 `loaders/unique-key-columns.test.ts` (U).** (a) A literal map from every schema table to its expected key
columns, derived from schema.md's DDL rather than from the code. For example `legislators` → {id, slug, source,
source_id}; `districts` → {id, code, cycle, level, chamber, state, number}; `legislator_identifiers` →
{legislator_id, scheme, value}; `summaries` → {id, bill_version_id, model, prompt_version, input_sha256, vote_id};
`subscribers` → {id, unsubscribe_token} (the `lower(email)` expression index names no column). The table list
itself is derived (`listSchemaTableNames`), so a new table fails the test until it is added. (b) `updated_at` is in
no table's key set. (c) Every table without a non-key column has no inbound foreign key (walk every table's
`foreignKeys`). Today that means `legislator_identifiers` is unreferenced. (d) `selectInsertOnlyPlaceholder`
returns `updatedAt` for every table that has it, `legislatorId` for `legislator_identifiers` with target
`[legislatorId, scheme]`, and `generator` for `summaries` (its first non-key column).

**8.2.2 `loaders/insert-only-lock-strength.integration.test.ts` (I, `useTestDatabase`, a second pool for the
probe).** Each case runs the loader inside `db.transaction(async (tx) => { …; await probe(); })`, so the
transaction is still open while the probe runs on the other pool.
1. Seed a session and a bill. `upsertBySourceKey(tx, bills, [sameRow], { managedColumns: [] })` → `unchanged`.
   Probe: `begin; select id from bills where id = $1 for key share nowait; rollback` succeeds. On today's code it
   fails with 55P03. The implementer runs it against today's code first and sees it fail.
2. Same, but the probe inserts a `bill_actions` row for the bill under `set local lock_timeout = '2s'` and
   succeeds: a real foreign-key check.
3. Control for the `slug` note: `managedColumns: ['slug']` with the stored slug (`unchanged`). The probe's
   `for key share nowait` fails with 55P03.
4. Removable table (A9): an insert-only conflict on `votes`. The probe's `for key share nowait` on the vote
   succeeds.

**8.2.3 Foreign-key walk (`removable-table.test.ts`, U).** For every schema table, for every
`getTableConfig(table).foreignKeys[*].reference()` whose `foreignTable` is removable, render `child.column →
parent`. Sort and compare with the pinned list:
```ts
/**
 * Joins on which readers must also apply notRemoved(parent) (design rule 6): a row under a removed parent is
 * hidden. When this list changes, every reader that joins through the new edge must filter the parent.
 */
const REMOVABLE_PARENT_EDGES = [
  'summaries.bill_version_id → bill_versions',
  'summaries.vote_id → votes',
  'vote_positions.vote_id → votes',
] as const;
```
A second assertion pins the complementary fact that `notRemoved`'s JSDoc relies on: the parents of
`bill_actions`, `bill_versions`, `sponsorships` (`bills`), `terms` (`legislators`, `districts`) and
`subscriber_districts` (`subscribers`, `districts`) are not removable.

**8.2.4 Convention guard (`soft-delete-convention.acceptance.test.ts`, U).** The checks become:
- no `delete … from` SQL clause in code or strings, case-insensitive (unchanged);
- no `delete` operator call: `(?<![\w$.])delete\s*\(`;
- no `.delete(` call unless its receiver is declared in the same file as a collection: `const|let <name> … = new
  (Map|Set|WeakMap|WeakSet)` or `<name>: (Readonly)?(Map|Set)<`. Any other receiver fails, including a closing
  parenthesis or bracket (`(transaction as Database).delete(…)`).

Scanner cases, run as plain strings: flagged are `executor.delete(table)`, `transaction\n  .delete(votes)`,
``sql`DELETE FROM votes` ``, `(transaction as Database).delete(votes)` and `delete (row.key)`. Allowed are
`seen.delete(key)` with `const seen = new Set<string>()`, and `byKey.delete(k)` with a parameter `byKey:
Map<string, number>`. The real scan over `loaders/` still passes. This file keeps excluding itself.

**8.2.5 `mark-rows-removed.validation.test.ts` (U, untouchable executor).** `keepKeys` `['a', null]`,
`[undefined]`, `[42]` and `['']` each throw `InvalidLoaderArgumentError` naming the index. Scope
`[{ column: votes.source, value: 'openstates' }]` throws, and the message names `session_id` and `bill_id`. A scope
with `votes.sessionId` passes validation: the call reaches the executor and fails with the untouchable executor's
error, not with `InvalidLoaderArgumentError`.

**8.2.6 Scripts (`migration-and-scripts.acceptance.integration.test.ts`, P and I).** The test spawns children with
`env: { ...process.env, ...overrides }` and builds variable-free environments by destructuring, so it never
mutates `process.env`.
- Port 1: `connectTestDatabase({ connectionString: 'postgres://justus:justus@localhost:1/justus_test' })` →
  `TestDatabaseUnavailableError` in under 10 s, message contains `just up`.
- Migrate without `DATABASE_URL` → exit 1, stderr `ENV_INVALID` and `DATABASE_URL: missing`.
- Reset, remote: `DATABASE_URL=postgres://u:p@db.example.invalid:5432/justus_x`, `TEST_DATABASE_URL` a fresh local
  name → exit 1, stderr `DB_RESET_REFUSED` and `--i-know-this-is-remote`, and no `ENOTFOUND` (it never connected).
- Reset, remote with the flag → exit 1 with a connection error (`ENOTFOUND`): the guard let it through. The local
  test URL is never touched, because the remote one fails first.
- Reset, protected name: `DATABASE_URL=postgres://justus:justus@localhost:5433/m1_09_guard_production` (does not
  exist) with the flag → exit 1, `DB_RESET_REFUSED`, `*_production`. A `finally` drops that name if it exists, so a
  broken guard creates nothing that lingers.
- Unknown argument → exit 1, `DB_SCRIPT_USAGE`.
- Scratch databases are named with `buildFreshDatabaseConnectionString`, so `db-clean-test` recognizes them.
- `clean-test-databases.ts --dry-run`: create one fresh-named database and leave it idle, then run the script
  (child process, `TEST_DATABASE_URL` from the environment). Its output lists that name under "would drop", and
  the database still exists afterwards. A `finally` drops it. The suite never runs the script without
  `--dry-run`: a server-wide sweep could drop a concurrently running file's idle database.

**8.2.7 `tools/justfile-db-recipes.acceptance.integration.test.ts` (P, real `just`).**
- `just --show check` contains `db-check-migrations`.
- `just db-check-migrations` exits 0 on the repository.
- With `drizzle/` copied to a temp directory, the latest migration's SQL and snapshot removed and the journal
  truncated: `just --set drizzle_migrations <abs temp dir> db-check-migrations` exits 1, and stderr contains
  `disagree` and `Only in`.
- After both runs no `packages/db/.drizzle-check-*` directory remains.
- `just --set node_ts <argv printer> db-reset --i-know-this-is-remote` delivers
  `['packages/db/src/reset.ts', '--i-know-this-is-remote']`, and the same for `db-clean-test --dry-run`.

**8.2.8 Lock timeouts.**
- `advisory-lock.test.ts` (U, fake client): the statement sequence is `begin`, `set_config('lock_timeout', '200',
  true)`, `pg_advisory_lock`, `commit`. A 55P03 rejection becomes `AdvisoryLockTimeoutError` with the original as
  `cause`, and the client is released with `destroy = true`. A timeout of 0, -1 or 1.5 throws `RangeError` before
  any query. The existing unlock and AggregateError cases are kept.
- `advisory-lock.integration.test.ts` (I): connection A holds key K. `acquireSessionAdvisoryLock(B, K, { timeoutMillis:
  200 })` rejects with `AdvisoryLockTimeoutError` in under 2 s. Once A releases, C acquires with a timeout, and
  `show lock_timeout` on C then returns `0`: the setting did not outlive its transaction.
- `testing/test-database.integration.test.ts` (I, inside `useTestDatabase`, so this file holds the test lock):
  `acquireTestDatabaseLock(pool, { timeoutMillis: 200, databaseDescription })` from a new connection rejects, and
  the message names the test-database lock and the description. Holding `MIGRATION_ADVISORY_LOCK_KEY` on one
  connection makes `applyMigrations(handle, { lockTimeoutMillis: 200 })` reject with the migration lock's message.
- Conformance suite (R, timing observed in the test report): `beforeAll` connects, takes the test lock, migrates,
  reads six catalog result sets (tables, columns of all public tables, enum labels, foreign keys, indexes, check
  constraints), releases the lock and closes. Every `it` asserts against that in-memory snapshot. There is no
  truncation and no query inside an `it`. The 74 cases and their messages are otherwise unchanged.

**8.2.9 Smaller units.** `reset-guard.test.ts`: argv `[]`, `[flag]`, `[flag, flag]`, `['--force']`; the guard decision
table over local, remote and protected names with and without the flag. `throwaway-databases.test.ts`: the builder's
output satisfies the matcher. Names that match: `justus_test_fresh_0123456789ab`, `justus_m1_14_test_fresh_…`,
`justus_ingest_0123456789ab_test`, `justus_m1_14_ingest_…_test`. Names that do not: `justus`, `justus_test`,
`justus_production`, `justus_m1_14_test`, `postgres`, uppercase hex, 11 hex characters, a missing `_test`, a
trailing suffix. `planThrowawayCleanup` splits idle from in-use and sorts by name. `seed/indiana-state-fips.test.ts`
covers A19. `no-env-mutation.test.ts`: no file under `packages/db/src` assigns to or deletes a `process.env` key
(pattern scan; this file excludes itself). `seed.integration.test.ts` gains the A16 case.

### 8.3 Existing tests whose contract changes

- `conflict-update.test.ts:80`: the insert-only placeholder is `updatedAt`, rendered `"legislators"."updated_at"`.
- Scopes without a foreign-key column gain `{ column: votes.sessionId, value: sessionId }`. Every such row has a
  session, so the tests keep their meaning. Known sites: `upsert-by-source-key.soft-delete.integration.test.ts:269`,
  `soft-delete-upsert-by-source-key.acceptance.integration.test.ts` (7 calls), `soft-delete-scoped-transaction.acceptance.integration.test.ts`
  (3) and `removable-table.acceptance.integration.test.ts:88,109,126` (3). Fix any other site the suite reports the
  same way. Validation order keeps null-value scope cases (`loader-validation.soft-delete.test.ts:229`) failing on
  the value check first.
- `forbid-deletes.integration.test.ts`: `leftovers()` counts by `FORBID_DELETES_FUNCTION_PREFIX`.
- `advisory-lock.test.ts`: the fake client sees the four-statement lock sequence.
- `migration-and-scripts.acceptance.integration.test.ts`: see §8.2.6.
- `schema-conformance.acceptance.integration.test.ts`: see §8.2.8.
- `run-script.test.ts`, `errors.test.ts`, `errors.round2.test.ts`: messages unchanged; they gain JustUsError
  assertions.
- `packages/geo/src/districts/indiana-district-index.test.ts`: the drift case is removed (moved to db).
- Ingest and geo outputs that print a `JustUsError`'s code now show it for db errors too. Any snapshot of such a
  line is updated. None is known; the implementer runs the whole suite.

### 8.4 Fixtures

None. No HTTP is involved. The recipe test builds its migrations copy in a temp directory at run time.

### 8.5 Review checks

- `rg -n "per-scope" packages/db/src` prints nothing. `rg -n "READ COMMITTED" packages/db/src/loaders/replace-child-set.ts`
  prints the Isolation bullet.
- `just check` is green, and `git status` is clean afterwards (no scratch left behind).
- `just db-reset` on the local dev setup still resets `justus` and `justus_test`. **Never** point any check at
  `justus_production`.
- Out of scope, noted for the orchestrator: two ingest tests mutate `process.env.TZ` in-process
  (`senate-timestamp.acceptance.test.ts`, `eastern-time.test.ts`). They restore it, but they share A18's hazard. A
  candidate for M1-13 or a later card.

## 9. Alternatives considered

**Insert-only placeholder (A1).**
- *Always `updated_at`, and throw for tables without it.* That breaks insert-only calls on
  `legislator_identifiers` (`upsert-by-natural-key.round2.integration.test.ts:90`). Rejected.
- *Mirror Postgres exactly* (ignore partial unique indexes for key membership). It gives the same choice for every
  current table. The conservative set can never pick a key column, so it is simpler and never wrong.
- *`ON CONFLICT DO NOTHING` for non-removable insert-only calls.* That takes no row lock at all. But it splits the
  statement builder into two shapes and drops the guarantee the loaders document (the conflicting row stays locked,
  so the follow-up SELECT finds it), for no gain the placeholder fix does not already give. Rejected.
- *Keep the placeholder and document it.* The card asks for the fix. The fix is one function.

**`replaceChildSet` isolation (A4).** *Fail fast at run time* by folding `current_setting('transaction_isolation')`
into the child-set lock statement. That costs no round trip and fits "fail fast", but it goes beyond A4 and no
caller uses another level. A cheap follow-up if one ever does.

**`keepKeys` (A7a).** *Drop null elements silently.* That would mask a mapper bug. Rejected: fail fast.

**Scope (A7d).** *Require a declared parent column per table* instead of "some foreign-key column". That is more
precise but needs per-table configuration. "Some foreign-key column" catches the reviewed mistake (a whole source)
with none.

**Delete guards (A7b).**
- *A shared function plus per-call trigger names.* Cleanup would still need reference counting to drop the
  function safely. Rejected.
- *A session setting (GUC) the trigger checks.* That guards only the connection that sets it, but the loaders run
  on pool connections. Rejected: the guard must stay database-wide.

**Lock waits (A14).**
- *Poll `pg_try_advisory_lock` with backoff.* It could report the holder's pid, but it adds a loop and round trips.
  `lock_timeout` is native, so the remedy text names the query that finds the holder instead.
- *Raise `hookTimeout` again.* That hides the wait.
- *A database per file for the db package*, as ingest's `useIsolatedTestDatabase` does. That removes the shared
  lock entirely but costs a create-and-migrate per file (about 60 files). It is a larger change that can be its own
  card if waits persist after the conformance suite gets cheaper.

**Zero diff (A13).**
- *A Vitest test on `drizzle-kit/api`* (`generateDrizzleJson` against the latest snapshot, then
  `generateMigration`). It is pure and runs inside the suite. But the API uses the same interactive rename
  resolvers, which can call `process.exit` inside a worker on an ambiguous diff, and the card names `drizzle-kit
  generate`. Rejected for the recipe.
- *`drizzle-kit check`.* That checks snapshot consistency, not schema drift.
- *`generate` in place, then `git status --porcelain`.* That leaves files behind on failure and fails falsely on
  intended uncommitted work.

**`db-reset` guard (A12).** *A host allowlist in env*, or *an interactive confirmation*. The first is more
configuration. The second breaks non-interactive use. The card specifies the flag.

**Throwaway cleanup (A20).**
- *Automatic, at `useTestDatabase` or global-setup start.* That would drop a concurrent run's database whose pool
  is momentarily idle (pg.Pool closes idle clients after 10 s). Rejected.
- *Timestamps in names with an age threshold.* That changes ingest's naming (M1-13 territory) for a marginal gain.
- *Match only the configured test database's names.* That would miss leftovers from deleted worktrees.

**Database-name parity (A5).** *Delegate to `pg-connection-string`.* It is a transitive dependency, so this would
add a declared dependency. *Construct `new pg.Client({ connectionString })` and read `.database`.* That is exact,
but it builds a client for every parse. Chosen: replicate the two-line re-encoding and use `new pg.Client` as the
oracle in the parity test, so a `pg` upgrade that changes the rule fails the test.

**argv parsing without zod (A12, A20).** CLAUDE.md asks for zod at every boundary, CLI arguments included. zod is
not a dependency of `@just-us/db`, and the orchestrator ruled out new dependencies. Each script accepts one literal
flag. §10 Q5 asks whether to keep plain parsing or declare zod in `@just-us/db`.

## 10. Open questions for Dakota

Each question and recommendation is one line, so it can be quoted verbatim. The rationale follows.

**Q1 (A15).** *Question:* Versions are never deleted since M1-10, so the summaries cascade cannot fire. Confirm
"summaries stay attached" and close A15 without a schema change?
*Recommendation:* Yes. Consider `on delete restrict` on its own card in M3.
Rationale: `replaceChildSet` marks a vanished version `removed_at`. A reappearing version is restored with the same
id, and its summaries come back with it. Readers hide the summaries of a removed version through
`notRemoved(bill_versions)` (the edge is pinned by the foreign-key walk). No code path deletes a version; only test
truncation removes rows. `restrict` would stop a manual `DELETE FROM bill_versions` from silently erasing reviewed,
paid-for summaries, but it is a non-additive constraint change with nothing to protect until M3.

**Q2 (A16).** *Question:* Who owns the `legislative_sessions` dates?
*Recommendation:* Seeded, human-verified dates win. Indiana ingest fills only nulls and keeps Open States' dates in
`raw`. Federal ingest re-asserts the computed dates. This is today's behaviour.
Rationale: Open States gives 2026 as 2026-01-09 → 2026-04-29 (the constitutional deadline; sine die was
2026-02-27) and 2025 as 2025-01-09 → 2025-04-29, with `active` null. The seed is git-tracked and researched, and a
re-seed restores its dates; correct a date by editing the seed. The federal dates are computed facts equal to the
seed. Follow-up to file separately: seed the 2027 session before Organization Day (2026-11-17), with `end_on` =
2027-04-29 (the deadline) until the real sine die is known.

**Q3 (A2, A21).** *Question:* Indiana: add a run-level lock, or document that the per-bill lock suffices?
*Recommendation:* Add a run-level lock for the whole `ingest indiana` (R1) and keep the per-bill lock.
Rationale: per-bill locks keep rows consistent (single-row re-resolution updates guarded by `legislator_id is null`;
sorted loader writes), but not runs. Two concurrent runs spend the 250-request daily Open States budget twice, read
the same watermark, interleave roster and term writes, and can race a vote moving between two bills. A run-level
lock is also what makes stale-run abandonment safe (A22: under the lock, R2 sweeps the `indiana:` family).

**Q4 (A12).** *Question:* Must `db-reset` refuse non-local hosts?
*Recommendation:* Yes, unless `--i-know-this-is-remote` is passed. Also refuse `*_production` names with no
override, because the production stand-in is local.
Rationale: the production stand-in `justus_production` lives on the local server, where a host rule cannot protect
it. The runbook points `DATABASE_URL` at it for `just ingest` and `just qa`, so one stray
`DATABASE_URL=…/justus_production just db-reset` would erase the backfill. A later remote production keeps both
protections.

**Q5 (minor).** *Question:* May the two db scripts parse their single flag without zod?
*Recommendation:* Yes, as a documented exception. Otherwise declare `zod` in `@just-us/db`.
Rationale: CLAUDE.md asks for zod at every boundary, CLI arguments included. Each script takes one literal flag, zod
is not a dependency of `@just-us/db`, and the orchestrator ruled out new dependencies. The parsing is two lines per
script and unit-tested. `zod` is already in the lockfile.

## 11. Orchestrator addendum (2026-10-07): gate 1 decisions

Dakota approved the design with every §10 recommendation: **Q1** close A15 without a schema change (`on delete
restrict` is a candidate card in M3); **Q2** seeded, human-verified `legislative_sessions` dates win, Indiana ingest
fills only nulls and keeps Open States' dates in `raw`, federal ingest re-asserts the computed dates (apply §1.2 item 5
at merge); **Q3** the Indiana run-level lock is added, by M1-13 (R1, with R2), keeping the per-bill lock; **Q4** `db-reset`
refuses non-local hosts and `*_production` names without `--i-know-this-is-remote`; **Q5** the two db scripts parse
their single flag without zod, as a documented exception.

Two notes for the implementer:
- **A19 and M1-14.** M1-14 has merged (2026-10-07). The branch starts from the merged `main`, so the `INDIANA_STATE_FIPS`
  swap in `packages/geo/src/districts/resolve-districts.ts` is a direct edit; §1.4's rebase note no longer applies.
- **New test-only item (from the M1-14 review, 2026-10-03).** `loaders/upsert-by-source-key.round2.integration.test.ts:374`
  failed once because Postgres `now()` went back 88 ms (VM clock). Assert that the row's `xmin` changed (or did not)
  rather than ordering `updated_at` values; do not sleep.
