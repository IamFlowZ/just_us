/**
 * Release directory names and pruning (M2-10). A release is `releases/<name>` under the site root;
 * names sort by build time, so the newest is the lexically greatest.
 */

/** '20261219T221500Z-1a2b3c4' (UTC instant, then the first 7 hex digits of the sha): sorts by time. */
export const RELEASE_NAME_PATTERN: RegExp = /^\d{8}T\d{6}Z-[0-9a-f]{7}$/;

/** How many releases stay on disk (the current one always among them). */
export const RELEASES_KEPT = 5;

/** A build in progress or a crashed one: never release-shaped, removed before the next build. */
export const PARTIAL_RELEASE_SUFFIX = '.partial' as const;

const GIT_REVISION_PATTERN = /^[0-9a-f]{7,40}$/;
const SHORT_REVISION_LENGTH = 7;

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Pure. The release name for a build started at `builtAt` from `gitRevision`. Throws RangeError (a
 * programmer error) for an invalid date or a revision that is not 7–40 lower-case hex digits.
 */
export function releaseName(builtAt: Date, gitRevision: string): string {
  if (Number.isNaN(builtAt.getTime())) {
    throw new RangeError('releaseName: builtAt is not a valid date');
  }
  if (!GIT_REVISION_PATTERN.test(gitRevision)) {
    throw new RangeError(`releaseName: "${gitRevision}" is not a lower-case hex git revision`);
  }
  const stamp = [
    String(builtAt.getUTCFullYear()).padStart(4, '0'),
    twoDigits(builtAt.getUTCMonth() + 1),
    twoDigits(builtAt.getUTCDate()),
    'T',
    twoDigits(builtAt.getUTCHours()),
    twoDigits(builtAt.getUTCMinutes()),
    twoDigits(builtAt.getUTCSeconds()),
    'Z',
  ].join('');
  return `${stamp}-${gitRevision.slice(0, SHORT_REVISION_LENGTH)}`;
}

/**
 * Pure. Names to remove: all but the newest `keep` release-shaped names, never `current`, and never
 * anything that does not match {@link RELEASE_NAME_PATTERN} (partials, foreign files). Returned
 * oldest first.
 */
export function choosePrunableReleases(
  names: readonly string[],
  current: string | undefined,
  keep: number,
): readonly string[] {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new RangeError(`choosePrunableReleases: keep must be a positive integer, got ${keep}`);
  }
  const newestFirst = [...new Set(names)]
    .filter((name) => RELEASE_NAME_PATTERN.test(name))
    .sort((left, right) => (left < right ? 1 : left > right ? -1 : 0));
  return newestFirst
    .slice(keep)
    .filter((name) => name !== current)
    .reverse();
}
