/**
 * M2-17: reads openstates/people at a pinned commit through the process's shared HttpClient. Two
 * hosts: api.github.com for the two directory listings, raw.githubusercontent.com for each file
 * (both registered in `@just-us/shared` host policies). No Open States API request, no daily budget.
 */
import {
  formatSchemaIssues,
  type HttpClient,
  HttpHostPausedError,
  type HttpResult,
  HttpRetryExhaustedError,
  HttpStatusError,
  KNOWN_HOSTS,
  summarizeSchemaIssues,
} from '@just-us/shared';
import { z } from 'zod';
import {
  OpenStatesPeopleRepoCommitInvalidError,
  OpenStatesPeopleRepoListingError,
  OpenStatesPeopleRepoUnavailableError,
} from '../errors.js';
import {
  GIT_COMMIT_SHA_OR_ABBREVIATION_PATTERN,
  GITHUB_CONTENTS_LISTING_LIMIT,
  gitHubContentsListingSchema,
  type IndianaPeopleDirectory,
  OPENSTATES_PEOPLE_REPOSITORY,
  PERSON_FILE_EXTENSION,
  PERSON_FILE_NAME_PATTERN,
  type PeopleRepoFileRef,
  type PeopleRepoListingEntry,
} from './people-repo-dtos.js';

/** GitHub's REST media type (https://docs.github.com/en/rest). */
export const GITHUB_REST_ACCEPT = 'application/vnd.github+json';

/** Reads the repository; every method makes exactly one request. */
export interface PeopleRepoClient {
  /** One api.github.com request. @throws OpenStatesPeopleRepoUnavailableError, OpenStatesPeopleRepoListingError */
  readonly listDirectory: (
    commit: string,
    directory: IndianaPeopleDirectory,
    signal?: AbortSignal,
  ) => Promise<readonly PeopleRepoListingEntry[]>;
  /** One raw.githubusercontent.com request (getText). @throws OpenStatesPeopleRepoUnavailableError */
  readonly fetchFile: (ref: PeopleRepoFileRef, signal?: AbortSignal) => Promise<string>;
}

const REPOSITORY_PATH = `${OPENSTATES_PEOPLE_REPOSITORY.owner}/${OPENSTATES_PEOPLE_REPOSITORY.name}`;

const commitShaSchema = z.string().regex(GIT_COMMIT_SHA_OR_ABBREVIATION_PATTERN);

/** @throws OpenStatesPeopleRepoCommitInvalidError unless `commit` is a 7–40 lowercase hex SHA. */
function assertCommitSha(commit: string): void {
  if (!commitShaSchema.safeParse(commit).success) {
    throw new OpenStatesPeopleRepoCommitInvalidError(commit);
  }
}

/**
 * `https://api.github.com/repos/openstates/people/contents/<directory>?ref=<commit>`.
 * @throws OpenStatesPeopleRepoCommitInvalidError for a commit that is not a hex SHA.
 */
export function peopleRepoListingUrl(commit: string, directory: IndianaPeopleDirectory): URL {
  assertCommitSha(commit);
  const url = new URL(
    `https://${KNOWN_HOSTS.gitHubApi}/repos/${REPOSITORY_PATH}/contents/${directory}`,
  );
  url.searchParams.set('ref', commit);
  return url;
}

/**
 * `https://raw.githubusercontent.com/openstates/people/<commit>/<directory>/<name>`, the name percent-encoded.
 * @throws OpenStatesPeopleRepoCommitInvalidError for a commit that is not a hex SHA.
 */
export function peopleRepoRawUrl(
  commit: string,
  directory: IndianaPeopleDirectory,
  fileName: string,
): URL {
  assertCommitSha(commit);
  const segments = [REPOSITORY_PATH, commit, directory, fileName]
    .flatMap((part) => part.split('/'))
    .map((segment) => encodeURIComponent(segment));
  return new URL(`https://${KNOWN_HOSTS.gitHubRaw}/${segments.join('/')}`);
}

/**
 * Pure: a validated listing → the entries we act on. Ignores non-files and names without `.yml`; a
 * `.yml` name without a person uuid is `unrecognised`.
 * @throws OpenStatesPeopleRepoListingError when the listing may be truncated or an entry's path is
 *   not `<directory>/<name>`.
 */
export function classifyListing(
  commit: string,
  directory: IndianaPeopleDirectory,
  listing: z.output<typeof gitHubContentsListingSchema>,
): readonly PeopleRepoListingEntry[] {
  if (listing.length >= GITHUB_CONTENTS_LISTING_LIMIT) {
    throw new OpenStatesPeopleRepoListingError({
      directory,
      commit,
      problem: 'truncated',
      detail: `${listing.length} entries; the contents API lists at most ${GITHUB_CONTENTS_LISTING_LIMIT}`,
    });
  }
  const outside = listing.find((entry) => entry.path !== `${directory}/${entry.name}`);
  if (outside !== undefined) {
    throw new OpenStatesPeopleRepoListingError({
      directory,
      commit,
      problem: 'path-outside-directory',
      detail: `entry "${outside.name}" has path "${outside.path}"`,
    });
  }
  return listing
    .filter((entry) => entry.type === 'file' && entry.name.endsWith(PERSON_FILE_EXTENSION))
    .map((entry): PeopleRepoListingEntry => {
      const uuid = PERSON_FILE_NAME_PATTERN.exec(entry.name)?.groups?.['uuid'];
      return uuid === undefined
        ? { kind: 'unrecognised', directory, name: entry.name }
        : {
            kind: 'person-file',
            ref: {
              directory,
              fileName: entry.name,
              personIdFromFileName: `ocd-person/${uuid}`,
              rawUrl: peopleRepoRawUrl(commit, directory, entry.name),
            },
          };
    });
}

/**
 * The final status of an HTTP failure the client turns into OpenStatesPeopleRepoUnavailableError
 * (undefined for a network error, a timeout or a host pause), or null when the error is not one of
 * those and must propagate unchanged (an abort, a programmer error).
 */
function unavailableStatusOf(error: unknown): { readonly status: number | undefined } | null {
  if (error instanceof HttpStatusError) {
    return { status: error.status };
  }
  if (error instanceof HttpRetryExhaustedError) {
    const last = error.attempts.at(-1)?.outcome;
    return { status: last?.kind === 'status' ? last.status : undefined };
  }
  if (error instanceof HttpHostPausedError) {
    return { status: undefined };
  }
  return null;
}

async function requestOrUnavailable<T>(url: URL, send: () => Promise<HttpResult<T>>): Promise<T> {
  let result: HttpResult<T>;
  try {
    result = await send();
  } catch (error) {
    const unavailable = unavailableStatusOf(error);
    if (unavailable === null) {
      throw error;
    }
    throw new OpenStatesPeopleRepoUnavailableError({
      url: url.href,
      status: unavailable.status,
      cause: error,
    });
  }
  if (!result.ok) {
    throw new OpenStatesPeopleRepoUnavailableError({
      url: url.href,
      status: result.error.meta.status,
      missKind: result.error.kind,
    });
  }
  return result.value.value;
}

/** Binds the client to the process's shared HttpClient. */
export function createPeopleRepoClient(dependencies: {
  readonly http: HttpClient;
}): PeopleRepoClient {
  const { http } = dependencies;
  const client: PeopleRepoClient = {
    listDirectory: async (commit, directory, signal) => {
      const url = peopleRepoListingUrl(commit, directory);
      // Parsed here rather than by getJson, so a mismatch is a listing error naming the directory.
      const body = await requestOrUnavailable(url, () =>
        http.getJson(url, z.unknown(), { headers: { Accept: GITHUB_REST_ACCEPT }, signal }),
      );
      const listing = gitHubContentsListingSchema.safeParse(body);
      if (!listing.success) {
        throw new OpenStatesPeopleRepoListingError({
          directory,
          commit,
          problem: 'schema-mismatch',
          detail: formatSchemaIssues(summarizeSchemaIssues(listing.error)),
        });
      }
      return classifyListing(commit, directory, listing.data);
    },
    fetchFile: (ref, signal) =>
      requestOrUnavailable(ref.rawUrl, () => http.getText(ref.rawUrl, { signal })),
  };
  return Object.freeze(client);
}
