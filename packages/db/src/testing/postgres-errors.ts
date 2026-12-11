/**
 * Postgres error introspection for tests. Drizzle wraps driver errors in `DrizzleQueryError`
 * ("Failed query: ...") with the `pg` DatabaseError as `cause`, so assertions about which
 * constraint fired have to look through the chain instead of matching the message.
 */

/** SQLSTATE codes of the constraint violations and privilege refusals tests expect. */
export const POSTGRES_ERROR_CODES = {
  insufficientPrivilege: '42501',
  notNullViolation: '23502',
  foreignKeyViolation: '23503',
  uniqueViolation: '23505',
  checkViolation: '23514',
} as const;
/** The SQLSTATE codes tests assert on. */
export type PostgresErrorCode = (typeof POSTGRES_ERROR_CODES)[keyof typeof POSTGRES_ERROR_CODES];

/** The parts of a `pg` DatabaseError that tests care about. */
export interface PostgresErrorDetails {
  /** Five-character SQLSTATE, e.g. '23505'. */
  readonly code: string;
  readonly constraint: string | undefined;
  readonly message: string;
}

const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

function isPostgresErrorLike(
  value: unknown,
): value is { readonly code: string; readonly constraint?: unknown; readonly message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    SQLSTATE_PATTERN.test(value.code) &&
    'message' in value &&
    typeof value.message === 'string'
  );
}

/** Finds the Postgres error in `error` or its `cause` chain. */
export function findPostgresError(error: unknown): PostgresErrorDetails | undefined {
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !visited.has(current)) {
    visited.add(current);
    if (isPostgresErrorLike(current)) {
      return {
        code: current.code,
        constraint: typeof current.constraint === 'string' ? current.constraint : undefined,
        message: current.message,
      };
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

function describeUnknown(value: unknown): string {
  return value instanceof Error ? `${value.name}: ${value.message}` : String(value);
}

/**
 * Awaits `query` expecting it to fail with a Postgres violation of `constraintName`; throws a
 * descriptive error if it succeeds, fails differently, or names another constraint.
 */
export async function expectConstraintViolation(
  query: PromiseLike<unknown>,
  constraintName: string,
): Promise<PostgresErrorDetails> {
  let caught: unknown;
  let succeeded = false;
  try {
    await query;
    succeeded = true;
  } catch (error) {
    caught = error;
  }
  if (succeeded) {
    throw new Error(`Expected a violation of "${constraintName}" but the query succeeded`);
  }
  const details = findPostgresError(caught);
  if (details === undefined) {
    throw new Error(`Expected a Postgres error but got: ${describeUnknown(caught)}`, {
      cause: caught,
    });
  }
  if (details.constraint !== constraintName) {
    throw new Error(
      `Expected a violation of "${constraintName}" but got SQLSTATE ${details.code} on "${details.constraint ?? 'no constraint'}": ${details.message}`,
    );
  }
  return details;
}
