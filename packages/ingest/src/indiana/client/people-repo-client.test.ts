import type { FetchFunction } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  OpenStatesPeopleRepoCommitInvalidError,
  OpenStatesPeopleRepoListingError,
  OpenStatesPeopleRepoUnavailableError,
} from '../errors.js';
import {
  createReplayingPeopleRepo,
  fixtureFileRef,
  PEOPLE_REPO_FIXTURE_COMMIT,
  recordedPersonText,
  UNHELD_RETIRED_FILE_NAME,
} from '../test-support/people-repo-fixtures.js';
import {
  classifyListing,
  GITHUB_REST_ACCEPT,
  peopleRepoListingUrl,
  peopleRepoRawUrl,
} from './people-repo-client.js';
import { GITHUB_CONTENTS_LISTING_LIMIT } from './people-repo-dtos.js';

const COMMIT = PEOPLE_REPO_FIXTURE_COMMIT;

/** A fetch answering every request with one synthetic response, recording what was asked. */
function answering(
  status: number,
  body: string,
  contentType = 'application/json',
): { readonly fetch: FetchFunction; readonly requests: { url: string; accept: string | null }[] } {
  const requests: { url: string; accept: string | null }[] = [];
  return {
    requests,
    fetch: (url, init) => {
      requests.push({ url: url.href, accept: new Headers(init.headers).get('accept') });
      return Promise.resolve(
        new Response(body, { status, headers: { 'content-type': contentType } }),
      );
    },
  };
}

describe('URLs', () => {
  it('puts the commit in the listing query and the raw path, and encodes each segment', () => {
    expect(peopleRepoListingUrl(COMMIT, 'data/in/retired').href).toBe(
      `https://api.github.com/repos/openstates/people/contents/data/in/retired?ref=${COMMIT}`,
    );
    expect(peopleRepoRawUrl(COMMIT, 'data/in/legislature', 'Jeff--Gahan-x y#?.yml').href).toBe(
      `https://raw.githubusercontent.com/openstates/people/${COMMIT}/data/in/legislature/Jeff--Gahan-x%20y%23%3F.yml`,
    );
  });

  it('accepts an abbreviated SHA of 7 hex characters', () => {
    expect(peopleRepoRawUrl('d69af5a', 'data/in/retired', 'A.yml').pathname).toBe(
      '/openstates/people/d69af5a/data/in/retired/A.yml',
    );
  });

  it.each([
    ['..', 'a parent-directory segment'],
    ['../../main', 'a path'],
    ['main', 'a branch name (non-hex)'],
    ['d69af5', 'six characters'],
    [`${COMMIT}0`, '41 characters'],
    [COMMIT.toUpperCase(), 'uppercase hex'],
    ['d69af5a/x', 'a slash'],
    ['', 'empty'],
  ])('refuses %j (%s) with a typed error, in both URL builders', (commit) => {
    expect(() => peopleRepoRawUrl(commit, 'data/in/retired', 'A.yml')).toThrow(
      OpenStatesPeopleRepoCommitInvalidError,
    );
    expect(() => peopleRepoListingUrl(commit, 'data/in/retired')).toThrow(
      expect.objectContaining({ code: 'OPENSTATES_PEOPLE_REPO_COMMIT_INVALID', commit }),
    );
  });
});

describe('listDirectory (replayed)', () => {
  it('returns person files with refs built from the commit, never from the listing', async () => {
    const entries = await createReplayingPeopleRepo().listDirectory(COMMIT, 'data/in/retired');
    expect(
      entries.map((entry) => (entry.kind === 'person-file' ? entry.ref.fileName : entry.name)),
    ).toEqual(expect.arrayContaining([UNHELD_RETIRED_FILE_NAME, fixtureFileRef('zay').fileName]));
    const zay = entries.find(
      (entry) =>
        entry.kind === 'person-file' && entry.ref.fileName === fixtureFileRef('zay').fileName,
    );
    expect(zay).toEqual({ kind: 'person-file', ref: fixtureFileRef('zay') });
  });

  it('asks with the GitHub REST media type', async () => {
    const synthetic = answering(200, '[]');
    await createReplayingPeopleRepo(synthetic.fetch).listDirectory(COMMIT, 'data/in/legislature');
    expect(synthetic.requests).toEqual([
      { url: peopleRepoListingUrl(COMMIT, 'data/in/legislature').href, accept: GITHUB_REST_ACCEPT },
    ]);
  });

  it('refuses a listing that fails its schema', async () => {
    const synthetic = answering(200, JSON.stringify({ message: 'Not an array' }));
    await expect(
      createReplayingPeopleRepo(synthetic.fetch).listDirectory(COMMIT, 'data/in/legislature'),
    ).rejects.toMatchObject({
      code: 'OPENSTATES_PEOPLE_REPO_LISTING_INVALID',
      problem: 'schema-mismatch',
    });
  });

  it('turns a 404 into OpenStatesPeopleRepoUnavailableError', async () => {
    const synthetic = answering(404, JSON.stringify({ message: 'No commit found' }));
    const failure = createReplayingPeopleRepo(synthetic.fetch).listDirectory(
      COMMIT,
      'data/in/retired',
    );
    await expect(failure).rejects.toBeInstanceOf(OpenStatesPeopleRepoUnavailableError);
    await expect(failure).rejects.toMatchObject({
      context: { status: 404, missKind: 'not-found' },
    });
  });

  it("turns GitHub's 403 rate-limit answer into OpenStatesPeopleRepoUnavailableError, without retrying", async () => {
    const synthetic = answering(403, JSON.stringify({ message: 'API rate limit exceeded' }));
    await expect(
      createReplayingPeopleRepo(synthetic.fetch).listDirectory(COMMIT, 'data/in/retired'),
    ).rejects.toMatchObject({
      code: 'OPENSTATES_PEOPLE_REPO_UNAVAILABLE',
      context: { status: 403 },
    });
    expect(synthetic.requests).toHaveLength(1);
  });

  it('wraps a network failure after the retries (no status)', async () => {
    let attempts = 0;
    const offline: FetchFunction = () => {
      attempts += 1;
      return Promise.reject(new TypeError('fetch failed'));
    };
    const failure = createReplayingPeopleRepo(offline).listDirectory(COMMIT, 'data/in/retired');
    await expect(failure).rejects.toBeInstanceOf(OpenStatesPeopleRepoUnavailableError);
    await expect(failure).rejects.toMatchObject({ context: { url: expect.any(String) } });
    await expect(failure).rejects.not.toHaveProperty('context.status');
    expect(attempts).toBe(4);
  });

  it('lets an error that is not an HTTP failure propagate unchanged', async () => {
    const throwing: FetchFunction = () => Promise.reject(new RangeError('bug'));
    await expect(
      createReplayingPeopleRepo(throwing).listDirectory(COMMIT, 'data/in/retired'),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe('classifyListing (pure)', () => {
  const file = (name: string, directory = 'data/in/retired') => ({
    type: 'file' as const,
    name,
    path: `${directory}/${name}`,
  });

  it('ignores directories, symlinks and non-.yml names; flags a .yml name without a person uuid', () => {
    expect(
      classifyListing(COMMIT, 'data/in/retired', [
        { type: 'dir', name: 'sub', path: 'data/in/retired/sub' },
        { type: 'symlink', name: 'link.yml', path: 'data/in/retired/link.yml' },
        file('README.md'),
        file('Somebody.yml'),
        file(UNHELD_RETIRED_FILE_NAME),
      ]),
    ).toEqual([
      { kind: 'unrecognised', directory: 'data/in/retired', name: 'Somebody.yml' },
      {
        kind: 'person-file',
        ref: {
          directory: 'data/in/retired',
          fileName: UNHELD_RETIRED_FILE_NAME,
          personIdFromFileName: 'ocd-person/3e2f70f5-2f3a-425f-99ed-c7277eb2f13c',
          rawUrl: peopleRepoRawUrl(COMMIT, 'data/in/retired', UNHELD_RETIRED_FILE_NAME),
        },
      },
    ]);
  });

  it('refuses a listing that reaches the contents-API limit (it may be truncated)', () => {
    const listing = Array.from({ length: GITHUB_CONTENTS_LISTING_LIMIT }, (_, index) =>
      file(`Person-${index}.yml`),
    );
    expect(() => classifyListing(COMMIT, 'data/in/retired', listing)).toThrow(
      OpenStatesPeopleRepoListingError,
    );
    expect(() => classifyListing(COMMIT, 'data/in/retired', listing.slice(1))).not.toThrow();
  });

  it('refuses an entry whose path is not <directory>/<name>', () => {
    expect(() =>
      classifyListing(COMMIT, 'data/in/retired', [
        { type: 'file', name: 'a.yml', path: 'data/in/legislature/a.yml' },
      ]),
    ).toThrow(expect.objectContaining({ problem: 'path-outside-directory' }));
    expect(() =>
      classifyListing(COMMIT, 'data/in/retired', [
        { type: 'file', name: 'a.yml', path: '../a.yml' },
      ]),
    ).toThrow(OpenStatesPeopleRepoListingError);
  });
});

describe('fetchFile (replayed)', () => {
  it('returns the recorded text', async () => {
    expect(await createReplayingPeopleRepo().fetchFile(fixtureFileRef('genda'))).toBe(
      recordedPersonText('genda'),
    );
  });

  it('turns a missing file into OpenStatesPeopleRepoUnavailableError naming the URL', async () => {
    const synthetic = answering(404, '404: Not Found', 'text/plain');
    const ref = fixtureFileRef('genda');
    await expect(createReplayingPeopleRepo(synthetic.fetch).fetchFile(ref)).rejects.toMatchObject({
      code: 'OPENSTATES_PEOPLE_REPO_UNAVAILABLE',
      url: ref.rawUrl.href,
    });
  });
});
