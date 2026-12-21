/**
 * Test support (never imported by production code): the openstates/people exchanges recorded on
 * 2026-12-21 at commit d69af5a3 with `ingest indiana-term-history --dry-run --record-fixtures`, trimmed
 * (person files keep id, name, given_name, family_name, party and roles, verbatim; the listings keep
 * the files below plus Alan Morrison, a retired person no database holds). Replayed by URL through
 * `replayFetch`, because the long raw paths make the fixture slugs collide up to the hash.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createHttpClient,
  type FetchFunction,
  fixtureFileName,
  type HttpClient,
  KNOWN_HOSTS,
  perSecond,
  recordedExchangeSchema,
  replayFetch,
} from '@just-us/shared';
import {
  createPeopleRepoClient,
  type PeopleRepoClient,
  peopleRepoRawUrl,
} from '../client/people-repo-client.js';
import {
  type IndianaPeopleDirectory,
  OPENSTATES_PEOPLE_DEFAULT_COMMIT,
  PERSON_FILE_NAME_PATTERN,
  type PeopleRepoFileRef,
} from '../client/people-repo-dtos.js';

/** Where the trimmed exchanges live. */
export const PEOPLE_REPO_FIXTURES_DIRECTORY = join(
  import.meta.dirname,
  '..',
  'client',
  'fixtures',
  'people-repo',
);

/** The commit every fixture was recorded at. */
export const PEOPLE_REPO_FIXTURE_COMMIT = OPENSTATES_PEOPLE_DEFAULT_COMMIT;

/** The recorded person files, by the case each one covers (design §8.2). */
export const PEOPLE_REPO_FIXTURE_FILES = {
  /** Current member, one open role, start earlier than derived. */
  genda: {
    directory: 'data/in/legislature',
    fileName: 'Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml',
  },
  /** Mover with partial history (House role missing upstream). */
  davis: {
    directory: 'data/in/legislature',
    fileName: 'Michelle-Davis-7580d002-efd7-461a-80ee-06c82ab0db71.yml',
  },
  /** Closed role without start_date. */
  ellington: {
    directory: 'data/in/legislature',
    fileName: 'Jeff-Ellington-613fe860-b0c3-4d2e-8af8-47a76ed5ebe9.yml',
  },
  /** Four contiguous roles in one seat. */
  young: {
    directory: 'data/in/legislature',
    fileName: 'Michael-Young-01bb6149-aa0f-457f-b759-1338b6c8ae5f.yml',
  },
  /** Overlapping roles across two districts. */
  snow: {
    directory: 'data/in/legislature',
    fileName: 'Craig-Snow-d9c1cb89-9943-4afd-9353-8c771dcac356.yml',
  },
  /** Retired, both dates; a legislator with no terms. */
  zay: {
    directory: 'data/in/retired',
    fileName: 'Andy-Zay-85c3a6e4-8292-4e3f-a8f4-475aede6b9d6.yml',
  },
  /** Start later than derived; 2026-12-16 end later than observed. */
  mckinley: {
    directory: 'data/in/retired',
    fileName: 'Nick-McKinley-b5f773c4-4e25-4fac-b905-5aca0023100d.yml',
  },
  /** Retired, no start, curation-date end. */
  walker: {
    directory: 'data/in/retired',
    fileName: 'Greg-Walker-0bee6f8c-db8b-4e92-8bd4-799c71c55c2c.yml',
  },
  /** Non-legislative role ignored; legislative role without start. */
  sullivan: {
    directory: 'data/in/retired',
    fileName: 'Holli-Sullivan-636b7e08-fde1-4068-8bd8-323ce56dbfb4.yml',
  },
} as const satisfies Readonly<
  Record<string, { readonly directory: IndianaPeopleDirectory; readonly fileName: string }>
>;

/** A name of {@link PEOPLE_REPO_FIXTURE_FILES}. */
export type PeopleRepoFixturePerson = keyof typeof PEOPLE_REPO_FIXTURE_FILES;

/** Alan Morrison: listed in `retired/`, held by no database (a `skipped` file). */
export const UNHELD_RETIRED_FILE_NAME = 'Alan-Morrison-3e2f70f5-2f3a-425f-99ed-c7277eb2f13c.yml';

/** The file ref the client would build for a fixture person. */
export function fixtureFileRef(person: PeopleRepoFixturePerson): PeopleRepoFileRef {
  const { directory, fileName } = PEOPLE_REPO_FIXTURE_FILES[person];
  const uuid = PERSON_FILE_NAME_PATTERN.exec(fileName)?.groups?.['uuid'];
  if (uuid === undefined) {
    throw new Error(`fixture ${fileName} has no person uuid`);
  }
  return {
    directory,
    fileName,
    personIdFromFileName: `ocd-person/${uuid}`,
    rawUrl: peopleRepoRawUrl(PEOPLE_REPO_FIXTURE_COMMIT, directory, fileName),
  };
}

/** The recorded body of a URL, read through the same file-name rule replayFetch uses. */
export function recordedBody(url: URL): string {
  const exchange = recordedExchangeSchema.parse(
    JSON.parse(
      readFileSync(join(PEOPLE_REPO_FIXTURES_DIRECTORY, fixtureFileName('GET', url)), 'utf8'),
    ),
  );
  return exchange.response.body;
}

/** The recorded YAML text of a fixture person. */
export function recordedPersonText(person: PeopleRepoFixturePerson): string {
  return recordedBody(fixtureFileRef(person).rawUrl);
}

/** No pacing for the two GitHub hosts in tests (the production policies are tested in shared). */
const UNPACED_GITHUB_HOSTS = {
  [KNOWN_HOSTS.gitHubApi]: { rateLimit: perSecond(1_000, 1_000) },
  [KNOWN_HOSTS.gitHubRaw]: { rateLimit: perSecond(1_000, 1_000) },
} as const;

/** An HttpClient replaying the fixtures (or `fetch`), unpaced. */
export function createReplayingHttp(fetch?: FetchFunction): HttpClient {
  return createHttpClient({
    fetch: fetch ?? replayFetch({ directory: PEOPLE_REPO_FIXTURES_DIRECTORY }),
    hosts: UNPACED_GITHUB_HOSTS,
    random: () => 0,
  });
}

/** A people-repo client over the recorded fixtures. */
export function createReplayingPeopleRepo(fetch?: FetchFunction): PeopleRepoClient {
  return createPeopleRepoClient({ http: createReplayingHttp(fetch) });
}
