/**
 * `bills.latest_action_on` / `latest_action_text` as a function of the bill's live actions
 * (M2-18 U1). The same rule exists twice: `selectLatestAction` for mappers, and one SQL fragment
 * that `recomputeLatestActions` (writes) and `readLatestActionDrift` (counts) share. Which way a
 * same-day tie goes is source knowledge; the ingest package maps each source to a tie-break.
 */
import { type SQL, sql } from 'drizzle-orm';
import type { DatabaseExecutor } from '../client.js';
import { InvalidLoaderArgumentError } from '../errors.js';
import type { SourceSystem } from '../schema/enums.js';

/** How two live actions on the same `acted_on` are ordered: which `sequence` is newer. */
export const LATEST_ACTION_TIE_BREAKS = ['highest-sequence', 'lowest-sequence'] as const;
/** One of {@link LATEST_ACTION_TIE_BREAKS}. */
export type LatestActionTieBreak = (typeof LATEST_ACTION_TIE_BREAKS)[number];

/** The fields the rule reads, as mapped rows carry them. */
export interface LatestActionCandidate {
  readonly sequence: number;
  /** ISO date (YYYY-MM-DD), so string order is date order. */
  readonly actedOn: string;
  readonly description: string;
  readonly sourceKey: string;
}

function compareCodeUnits(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * Code-point order, which is exactly Postgres `collate "C"` on a UTF-8 database: "C" compares bytes
 * (memcmp), and UTF-8 byte order equals code-point order. JavaScript's `<` compares UTF-16 code
 * units instead, which differs once an astral character (a surrogate pair, 0xD800-0xDFFF) meets a
 * BMP character above U+DFFF (e.g. U+FF5E): UTF-16 sorts the astral one first, UTF-8 last.
 */
export function compareCodePoints(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  const leftPoints = Array.from(left, (character) => character.codePointAt(0) ?? 0);
  const rightPoints = Array.from(right, (character) => character.codePointAt(0) ?? 0);
  const shared = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = (leftPoints[index] ?? 0) - (rightPoints[index] ?? 0);
    if (difference !== 0) {
      return difference < 0 ? -1 : 1;
    }
  }
  return leftPoints.length - rightPoints.length < 0 ? -1 : 1;
}

/** Negative when `left` is newer than `right` under `tieBreak`. */
function compareNewestFirst(
  left: LatestActionCandidate,
  right: LatestActionCandidate,
  tieBreak: LatestActionTieBreak,
): number {
  const byDate = compareCodeUnits(right.actedOn, left.actedOn);
  if (byDate !== 0) {
    return byDate;
  }
  if (left.sequence !== right.sequence) {
    return tieBreak === 'highest-sequence'
      ? right.sequence - left.sequence
      : left.sequence - right.sequence;
  }
  // Must match the SQL's `source_key collate "C"`: code-point order, not UTF-16 code units.
  return compareCodePoints(left.sourceKey, right.sourceKey);
}

/**
 * The rule, in TypeScript. Newest `actedOn`; then the tie-break on `sequence`; then the lowest `sourceKey`
 * in code-point order (= the SQL's `collate "C"` on UTF-8) (a determinism guard only: both mappers give every action of a bill a unique
 * sequence). `actedAt` is ignored: Indiana never has it, and the federal rule matches the API without it.
 * Returns undefined for an empty set. Pure.
 */
export function selectLatestAction<Action extends LatestActionCandidate>(
  actions: readonly Action[],
  tieBreak: LatestActionTieBreak,
): Action | undefined {
  return actions.reduce<Action | undefined>(
    (newest, action) =>
      newest === undefined || compareNewestFirst(action, newest, tieBreak) < 0 ? action : newest,
    undefined,
  );
}

/** Which bills one call covers. */
export type LatestActionScope =
  | { readonly kind: 'bill'; readonly billId: string }
  | { readonly kind: 'source'; readonly source: SourceSystem };

/** What `recomputeLatestActions` did. */
export interface LatestActionRecompute {
  /** Bills in scope with at least one live action. */
  readonly billsWithLiveActions: number;
  /** Bills whose latest_action_on/text were rewritten (updated_at set to now()). */
  readonly changed: number;
}

/** What `readLatestActionDrift` found. */
export interface LatestActionDrift {
  readonly billsWithLiveActions: number;
  readonly drifted: number;
  /** Up to `exampleLimit` slugs, ordered by slug. */
  readonly exampleSlugs: readonly string[];
}

const SEQUENCE_DIRECTION: Readonly<Record<LatestActionTieBreak, SQL>> = {
  'highest-sequence': sql.raw('desc'),
  'lowest-sequence': sql.raw('asc'),
};

function assertTieBreak(tieBreak: LatestActionTieBreak): void {
  if (!(LATEST_ACTION_TIE_BREAKS as readonly string[]).includes(tieBreak)) {
    throw new InvalidLoaderArgumentError(
      `latest action: unknown tie-break ${JSON.stringify(tieBreak)}; expected one of ${LATEST_ACTION_TIE_BREAKS.join(', ')}`,
    );
  }
}

function scopeCondition(scope: LatestActionScope): SQL {
  switch (scope.kind) {
    case 'bill':
      return sql`a.bill_id = ${scope.billId}`;
    case 'source':
      return sql`b.source = ${scope.source}`;
  }
}

/**
 * The newest live action of every bill in scope, as a CTE body: `bill_id, acted_on, description`.
 * Bills with no live action have no row.
 */
function newestLiveActionQuery(tieBreak: LatestActionTieBreak, scope: LatestActionScope): SQL {
  assertTieBreak(tieBreak);
  return sql`select distinct on (a.bill_id) a.bill_id, a.acted_on, a.description
      from bill_actions a
      join bills b on b.id = a.bill_id
     where a.removed_at is null and ${scopeCondition(scope)}
     order by a.bill_id, a.acted_on desc, a.sequence ${SEQUENCE_DIRECTION[tieBreak]}, a.source_key collate "C"`;
}

/** Impossible states (a select of scalar subqueries always returns one row) throw plain errors. */
const COUNT_ROW_MISSING = 'latest action: the count query returned no row';

function toCount(value: unknown): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`latest action: expected a count, got ${String(value)}`);
  }
  return count;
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
): Promise<LatestActionRecompute> {
  const result = await executor.execute<{ bills_with_live_actions: unknown; changed: unknown }>(sql`
    with newest as (${newestLiveActionQuery(input.tieBreak, input.scope)}),
    changed as (
      update bills
         set latest_action_on = newest.acted_on,
             latest_action_text = newest.description,
             updated_at = now()
        from newest
       where bills.id = newest.bill_id
         and (bills.latest_action_on is distinct from newest.acted_on
              or bills.latest_action_text is distinct from newest.description)
      returning bills.id
    )
    select (select count(*) from newest) as bills_with_live_actions,
           (select count(*) from changed) as changed`);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(COUNT_ROW_MISSING);
  }
  return {
    billsWithLiveActions: toCount(row.bills_with_live_actions),
    changed: toCount(row.changed),
  };
}

/** Read-only twin of recomputeLatestActions: the same SQL fragment, counting instead of writing. */
export async function readLatestActionDrift(
  executor: DatabaseExecutor,
  input: {
    readonly tieBreak: LatestActionTieBreak;
    readonly scope: LatestActionScope;
    readonly exampleLimit: number;
  },
): Promise<LatestActionDrift> {
  if (!Number.isSafeInteger(input.exampleLimit) || input.exampleLimit < 0) {
    throw new InvalidLoaderArgumentError(
      `readLatestActionDrift: exampleLimit must be a non-negative integer, got ${input.exampleLimit}`,
    );
  }
  const result = await executor.execute<{
    bills_with_live_actions: unknown;
    drifted: unknown;
    example_slugs: unknown;
  }>(sql`
    with newest as (${newestLiveActionQuery(input.tieBreak, input.scope)}),
    compared as (
      select bills.slug,
             (bills.latest_action_on is distinct from newest.acted_on
              or bills.latest_action_text is distinct from newest.description) as drifted
        from newest
        join bills on bills.id = newest.bill_id
    )
    select (select count(*) from compared) as bills_with_live_actions,
           (select count(*) from compared where drifted) as drifted,
           array(select slug from compared where drifted
                  order by slug collate "C" limit ${input.exampleLimit}) as example_slugs`);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(COUNT_ROW_MISSING);
  }
  const exampleSlugs = row.example_slugs;
  if (!Array.isArray(exampleSlugs) || !exampleSlugs.every((slug) => typeof slug === 'string')) {
    throw new Error('readLatestActionDrift: example_slugs is not a text array');
  }
  return {
    billsWithLiveActions: toCount(row.bills_with_live_actions),
    drifted: toCount(row.drifted),
    exampleSlugs: Object.freeze([...exampleSlugs]),
  };
}
