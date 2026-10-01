import { fileURLToPath } from 'node:url';

/** Recorded senate.gov exchanges (M1-03 fixture format). */
export const SENATE_FIXTURE_DIRECTORY = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** The recorded congress-legislators exchange. */
export const CROSSWALK_FIXTURE_DIRECTORY = fileURLToPath(
  new URL('../../../crosswalk/fixtures/', import.meta.url),
);

/** Host whose fixtures live in {@link CROSSWALK_FIXTURE_DIRECTORY}. */
export const CROSSWALK_FIXTURE_HOST = 'unitedstates.github.io';

/** The fixture directory that holds the exchange for `url`. */
export function fixtureDirectoryFor(url: URL): string {
  return url.hostname === CROSSWALK_FIXTURE_HOST
    ? CROSSWALK_FIXTURE_DIRECTORY
    : SENATE_FIXTURE_DIRECTORY;
}
