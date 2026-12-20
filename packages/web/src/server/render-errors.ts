/**
 * The page-render counterpart of static-paths-errors.ts. Astro prints an error thrown while a page
 * renders as `<name>: <message>`, so a project error's stable code (WEB_UNOFFICIAL_SUMMARY, …) is
 * missing from the build log. Page frontmatter runs its model construction through this.
 */
import { isJustUsError } from '@just-us/shared';

/**
 * Runs `work`; a project error it throws is re-thrown as an Error that keeps the original's name
 * (the class, e.g. WebUnofficialSummaryError) and whose message starts with the code, with the
 * original as `cause`. Anything else propagates unchanged.
 */
export function withErrorCodeInRenderError<Result>(work: () => Result): Result {
  try {
    return work();
  } catch (error) {
    if (isJustUsError(error)) {
      throw Object.assign(new Error(`${error.code}: ${error.message}`, { cause: error }), {
        name: error.name,
      });
    }
    throw error;
  }
}
