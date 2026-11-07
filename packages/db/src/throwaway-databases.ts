/**
 * Throwaway test databases: the per-file databases the test helpers create beside
 * TEST_DATABASE_URL and drop when the file ends. A killed run leaves them behind, and
 * `just db-clean-test` finds them by their exact name shape. Pure: names, plans and messages only.
 */
import type { DatabaseSessionCount } from './database-admin.js';
import { ScriptUsageError } from './errors.js';

/** Random bytes in a throwaway database name: 12 lowercase hex characters. */
export const THROWAWAY_DATABASE_RANDOM_BYTES = 6;

const RANDOM_HEX_PATTERN = /^[0-9a-f]{12}$/;
/** `withFreshDatabase` and the scripts acceptance test: `<test database>_fresh_<12 hex>`. */
const FRESH_DATABASE_NAME_PATTERN = /^\S+_test_fresh_[0-9a-f]{12}$/;
/** `@just-us/ingest`'s useIsolatedTestDatabase: `<test database stem>_ingest_<12 hex>_test`. */
const INGEST_DATABASE_NAME_PATTERN = /^\S+_ingest_[0-9a-f]{12}_test$/;

/**
 * True for exactly the shapes the test helpers create, and nothing else:
 * - `^\S+_test_fresh_[0-9a-f]{12}$`   withFreshDatabase (its base always ends in `_test`);
 * - `^\S+_ingest_[0-9a-f]{12}_test$`  @just-us/ingest's useIsolatedTestDatabase.
 * The stem has no whitespace (the helpers never create such names). Both are anchored and end in
 * random hex, so no dev, test, or production database matches
 * (`justus`, `justus_test`, `justus_m1_12_test`, `justus_production` all fail).
 */
export function isThrowawayDatabaseName(databaseName: string): boolean {
  return (
    FRESH_DATABASE_NAME_PATTERN.test(databaseName) ||
    INGEST_DATABASE_NAME_PATTERN.test(databaseName)
  );
}

/**
 * `<test database>_fresh_<12 hex>`: the name `withFreshDatabase` and the scripts acceptance test
 * give their databases. `randomHex` is injected so the builder stays pure. Throws `RangeError`
 * unless it is 12 lowercase hex characters and the base ends in `_test` (so the name is one
 * `isThrowawayDatabaseName` recognizes).
 */
export function buildFreshDatabaseName(testDatabaseName: string, randomHex: string): string {
  if (!RANDOM_HEX_PATTERN.test(randomHex)) {
    throw new RangeError(
      `A throwaway database suffix is 12 lowercase hex characters, got ${JSON.stringify(randomHex)}`,
    );
  }
  const databaseName = `${testDatabaseName}_fresh_${randomHex}`;
  if (!isThrowawayDatabaseName(databaseName)) {
    throw new RangeError(
      `A throwaway database is named after a test database ending in "_test", got "${testDatabaseName}"`,
    );
  }
  return databaseName;
}

/** Which throwaway databases to drop (no sessions) and which to leave (in use). */
export interface ThrowawayCleanupPlan {
  readonly drop: ReadonlyArray<string>;
  readonly inUse: ReadonlyArray<string>;
}

/** Orders two strings by UTF-16 code unit: independent of locale and of the server's collation. */
function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/**
 * Splits the server's throwaway databases into idle ones (to drop) and ones with a session (to
 * leave alone), each sorted by name. Databases that are not throwaway are in neither list, whatever
 * their sessions.
 */
export function planThrowawayCleanup(
  databases: ReadonlyArray<DatabaseSessionCount>,
): ThrowawayCleanupPlan {
  const throwaways = databases
    .filter(({ name }) => isThrowawayDatabaseName(name))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
  return {
    drop: throwaways.filter(({ sessions }) => sessions === 0).map(({ name }) => name),
    inUse: throwaways.filter(({ sessions }) => sessions > 0).map(({ name }) => name),
  };
}

/** The only argument `db-clean-test` accepts. */
export const CLEAN_TEST_DRY_RUN_FLAG = '--dry-run';
export const CLEAN_TEST_USAGE = `Usage: just db-clean-test [${CLEAN_TEST_DRY_RUN_FLAG}]`;

/** Parsed `db-clean-test` arguments. */
export interface CleanTestArguments {
  /** True only when CLEAN_TEST_DRY_RUN_FLAG was passed: list, drop nothing. */
  readonly dryRun: boolean;
}

/**
 * `[]` → `{ dryRun: false }`; `[CLEAN_TEST_DRY_RUN_FLAG]` → `{ dryRun: true }`. Anything else
 * throws `ScriptUsageError` with CLEAN_TEST_USAGE. Plain parsing, a documented exception to "zod at
 * every boundary": one literal flag, and zod is not a dependency of @just-us/db (M1-09 Q5).
 */
export function parseCleanTestArguments(argv: ReadonlyArray<string>): CleanTestArguments {
  const [first, ...rest] = argv;
  if (first === undefined) {
    return { dryRun: false };
  }
  if (first === CLEAN_TEST_DRY_RUN_FLAG && rest.length === 0) {
    return { dryRun: true };
  }
  const problem =
    first === CLEAN_TEST_DRY_RUN_FLAG
      ? `db-clean-test takes ${CLEAN_TEST_DRY_RUN_FLAG} at most once and nothing else`
      : `db-clean-test does not accept ${JSON.stringify(first)}`;
  throw new ScriptUsageError(problem, CLEAN_TEST_USAGE);
}

function listNames(names: ReadonlyArray<string>): string {
  return names.length === 0 ? '(none)' : names.join(', ');
}

/**
 * What `db-clean-test --dry-run` prints: both lists, one line each, nothing dropped.
 * `testDatabaseDescription` is TEST_DATABASE_URL's `host:port/database`; the sweep covers its server.
 */
export function formatThrowawayCleanupPreview(
  testDatabaseDescription: string,
  plan: ThrowawayCleanupPlan,
): string {
  return [
    `Dry run on the server of ${testDatabaseDescription}: nothing was dropped.`,
    `would drop (idle): ${listNames(plan.drop)}`,
    `in use (left alone): ${listNames(plan.inUse)}`,
  ].join('\n');
}

/** What `db-clean-test` prints after dropping: `Dropped N …: …; left M in use: …`. */
export function formatThrowawayCleanupResult(result: {
  readonly dropped: ReadonlyArray<string>;
  readonly inUse: ReadonlyArray<string>;
}): string {
  return `Dropped ${result.dropped.length} throwaway test databases: ${listNames(result.dropped)}; left ${result.inUse.length} in use: ${listNames(result.inUse)}`;
}
