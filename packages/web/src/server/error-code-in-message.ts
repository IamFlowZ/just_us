/**
 * Keeps a project error's stable code (WEB_DATABASE_UNAVAILABLE, WEB_UNOFFICIAL_SUMMARY, …) in the
 * Astro build log, which the M2-04 attack tests require. Astro prints only the `message` (and the
 * cause's message) of an error thrown from a route's getStaticPaths, and `<name>: <message>` for an
 * error thrown while a page renders, so the code goes at the start of the message and the class
 * name is kept. Every page route's getStaticPaths and page model construction runs through this
 * (M2-18 merged the former render-errors.ts and static-paths-errors.ts here).
 */
import { isJustUsError } from '@just-us/shared';

/**
 * Re-throws a project error as an Error whose message starts with its code
 * ('WEB_DATABASE_UNAVAILABLE: Cannot reach …'), keeps the original class name in `name`, and holds the
 * original as `cause`. Anything else is re-thrown unchanged. Astro prints only the message from
 * getStaticPaths, and `<name>: <message>` from a render, so both keep the code.
 */
export function rethrowWithErrorCode(error: unknown): never {
  if (isJustUsError(error)) {
    throw Object.assign(new Error(`${error.code}: ${error.message}`, { cause: error }), {
      name: error.name,
    });
  }
  throw error;
}

/** Synchronous work (a page's model construction during render) through {@link rethrowWithErrorCode}. */
export function withErrorCode<Result>(work: () => Result): Result {
  try {
    return work();
  } catch (error) {
    return rethrowWithErrorCode(error);
  }
}

/** Asynchronous work (getStaticPaths, a route's reads) through {@link rethrowWithErrorCode}. */
export async function withErrorCodeAsync<Result>(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    return rethrowWithErrorCode(error);
  }
}
