/**
 * Stable codes for the errors thrown by `@just-us/shared`. Other packages declare their own registry
 * with a package prefix (`INGEST_…`, `GEO_…`) so codes stay globally unique and greppable.
 */
export const SHARED_ERROR_CODES = {
  ENV_INVALID: 'ENV_INVALID',
  HTTP_STATUS: 'HTTP_STATUS',
  HTTP_RETRY_EXHAUSTED: 'HTTP_RETRY_EXHAUSTED',
  HTTP_ABORTED: 'HTTP_ABORTED',
  HTTP_HOST_PAUSED: 'HTTP_HOST_PAUSED',
  HTTP_DAILY_BUDGET_EXHAUSTED: 'HTTP_DAILY_BUDGET_EXHAUSTED',
  HTTP_SCHEMA_MISMATCH: 'HTTP_SCHEMA_MISMATCH',
  HTTP_UNEXPECTED_MISS: 'HTTP_UNEXPECTED_MISS',
  HTTP_FIXTURE_MISSING: 'HTTP_FIXTURE_MISSING',
  HTTP_FIXTURE_INVALID: 'HTTP_FIXTURE_INVALID',
  /** Test helpers only (`@just-us/shared/testing`): work exceeded its linear bound (M2-20). */
  TEST_LINEAR_BOUND_EXCEEDED: 'TEST_LINEAR_BOUND_EXCEEDED',
} as const;

/** Union of every code in {@link SHARED_ERROR_CODES}. */
export type SharedErrorCode = (typeof SHARED_ERROR_CODES)[keyof typeof SHARED_ERROR_CODES];

/** Constructor input for {@link JustUsError}. */
export interface JustUsErrorOptions<Code extends string> {
  readonly code: Code;
  readonly message: string;
  readonly cause?: unknown;
  /** Log-safe detail. Never addresses, coordinates, keys, or URLs with sensitive query strings. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Base class of every error the project throws on purpose. Carries a stable machine-readable `code`,
 * a frozen log-safe `context`, and the underlying `cause` when there is one. `name` is the concrete
 * class name, so logs and `serializeError` identify the subclass.
 */
export class JustUsError<Code extends string = string> extends Error {
  readonly code: Code;
  readonly context: Readonly<Record<string, unknown>>;

  constructor(options: JustUsErrorOptions<Code>) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = options.code;
    this.context = Object.freeze({ ...options.context });
  }
}

/** True for any {@link JustUsError} subclass instance. */
export function isJustUsError(value: unknown): value is JustUsError {
  return value instanceof JustUsError;
}

/** True when `value` is a {@link JustUsError} carrying exactly `code`. */
export function hasErrorCode<Code extends string>(
  value: unknown,
  code: Code,
): value is JustUsError<Code> {
  return isJustUsError(value) && value.code === code;
}
