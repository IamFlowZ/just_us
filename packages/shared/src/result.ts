/** The success arm of a {@link Result}. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** The failure arm of a {@link Result}: an expected outcome the caller branches on, not an exception. */
export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

/**
 * An expected outcome modelled as data (no address match, a 304, an unresolved name). Programmer
 * errors and impossible states still throw; see CLAUDE.md "Errors".
 */
export type Result<T, E> = Ok<T> | Err<E>;

/** Wraps a value in a frozen {@link Ok}. */
export function ok<T>(value: T): Ok<T> {
  return Object.freeze({ ok: true, value });
}

/** Wraps an error value in a frozen {@link Err}. */
export function err<E>(error: E): Err<E> {
  return Object.freeze({ ok: false, error });
}

/** Narrows a {@link Result} to its {@link Ok} arm. */
export function isOk<T, E>(result: Result<T, E>): result is Ok<T> {
  return result.ok;
}

/** Narrows a {@link Result} to its {@link Err} arm. */
export function isErr<T, E>(result: Result<T, E>): result is Err<E> {
  return !result.ok;
}

/**
 * Returns the value of an {@link Ok}, or throws. For call sites where the Err case is a programmer
 * error or has already been ruled out. Without `toError`, the Err value itself must be an Error.
 */
export function unwrapOrThrow<T, E extends Error>(result: Result<T, E>): T;
/** Returns the value of an {@link Ok}, or throws `toError(error)`. */
export function unwrapOrThrow<T, E>(result: Result<T, E>, toError: (error: E) => Error): T;
export function unwrapOrThrow<T, E>(result: Result<T, E>, toError?: (error: E) => Error): T {
  if (result.ok) {
    return result.value;
  }
  if (toError !== undefined) {
    throw toError(result.error);
  }
  if (result.error instanceof Error) {
    throw result.error;
  }
  // Only reachable from untyped callers: the overloads require E extends Error here.
  throw new TypeError('unwrapOrThrow: the Err value is not an Error; pass a toError mapper');
}
