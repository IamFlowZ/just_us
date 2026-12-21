/**
 * The geocoder fixture recorder's one decision, pure and in its own module (M1-11): importing
 * `record-geocoder-fixtures.ts` runs it against the live Census, so its tests can only reach the
 * decision here. The recorder records into a temporary directory and checks the recordings there;
 * this decides whether they replace `census/fixtures/`.
 */

/** What the recorder does with a checked temporary directory. */
export const FIXTURE_COMMIT_ACTIONS = ['copy', 'keep-temp'] as const;

/** One of {@link FIXTURE_COMMIT_ACTIONS}. */
export type FixtureCommitAction = (typeof FIXTURE_COMMIT_ACTIONS)[number];

/**
 * `copy`: every check passed, so the recordings replace `census/fixtures/` and the temporary
 * directory is removed. `keep-temp`: a check failed, so `census/fixtures/` stays untouched and the
 * temporary directory is kept for inspection; `message` is what to print.
 */
export type FixtureCommitPlan =
  | { readonly action: 'copy' }
  | { readonly action: 'keep-temp'; readonly message: string };

/** Pure: the plan for recordings checked in `temporaryDirectory` with `problems` found. */
export function planFixtureCommit(
  problems: ReadonlyArray<string>,
  temporaryDirectory: string,
): FixtureCommitPlan {
  if (problems.length === 0) {
    return { action: 'copy' };
  }
  return {
    action: 'keep-temp',
    message:
      `${problems.join('\n')}\n` +
      'The recordings differ from the fixture lists, so census/fixtures/ was left untouched. ' +
      `The recordings are kept in ${temporaryDirectory} until the differences are understood.\n`,
  };
}
