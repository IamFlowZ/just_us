/**
 * Astro prints only the `message` (and the cause's message) of an error thrown from a route's
 * getStaticPaths: not its name, and not its stack's first line. The build log would then lose the
 * stable code an operator acts on (WEB_DATABASE_UNAVAILABLE, WEB_STORED_DATA_INVALID, …), which the
 * M2-04 attack tests require. Every page route's getStaticPaths runs through this.
 */
import { isJustUsError } from '@just-us/shared';

/**
 * Runs `work`; a project error it throws is re-thrown as an Error whose message starts with the
 * code ('WEB_DATABASE_UNAVAILABLE: Cannot reach …'), with the original as `cause`. Anything else
 * propagates unchanged.
 */
export async function withErrorCodeInMessage<Result>(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (isJustUsError(error)) {
      throw new Error(`${error.code}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}
