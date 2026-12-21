import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  fixtureFileRef,
  PEOPLE_REPO_FIXTURE_COMMIT,
  PEOPLE_REPO_FIXTURE_FILES,
  type PeopleRepoFixturePerson,
  recordedBody,
  recordedPersonText,
} from '../test-support/people-repo-fixtures.js';
import { peopleRepoListingUrl } from './people-repo-client.js';
import {
  GIT_COMMIT_SHA_PATTERN,
  gitHubContentsListingSchema,
  INDIANA_PEOPLE_DIRECTORIES,
  OPENSTATES_PEOPLE_DEFAULT_COMMIT,
  PERSON_FILE_NAME_PATTERN,
  peopleRepoPersonSchema,
} from './people-repo-dtos.js';

const FIXTURE_PEOPLE = Object.keys(PEOPLE_REPO_FIXTURE_FILES) as PeopleRepoFixturePerson[];
const CORE_SCHEMA = { version: '1.2', schema: 'core', uniqueKeys: true } as const;

describe('peopleRepoPersonSchema (recorded files at d69af5a3)', () => {
  it.each(FIXTURE_PEOPLE)('%s parses, and its id matches its file name', (person) => {
    const parsed = peopleRepoPersonSchema.parse(parse(recordedPersonText(person), CORE_SCHEMA));
    expect(parsed.id).toBe(fixtureFileRef(person).personIdFromFileName);
    expect(parsed.roles.length).toBeGreaterThan(0);
  });

  it('keeps dates and districts as strings (YAML 1.2 core schema)', () => {
    const genda = peopleRepoPersonSchema.parse(parse(recordedPersonText('genda'), CORE_SCHEMA));
    expect(genda.roles).toEqual([
      {
        start_date: '2022-11-09',
        type: 'lower',
        jurisdiction: 'ocd-jurisdiction/country:us/state:in/government',
        district: '41',
      },
    ]);
  });

  it('accepts executive roles without a district, and quoted dates (Sullivan)', () => {
    const sullivan = peopleRepoPersonSchema.parse(
      parse(recordedPersonText('sullivan'), CORE_SCHEMA),
    );
    expect(sullivan.roles.map((role) => [role.type, role.district ?? null])).toEqual([
      ['lower', '78'],
      ['secretary of state', null],
    ]);
  });

  it('refuses a role date that is not YYYY-MM-DD, and a malformed id', () => {
    const base = parse(recordedPersonText('genda'), CORE_SCHEMA) as Record<string, unknown>;
    expect(
      peopleRepoPersonSchema.safeParse({
        ...base,
        roles: [{ type: 'lower', jurisdiction: 'x', start_date: 2016 }],
      }).success,
    ).toBe(false);
    expect(
      peopleRepoPersonSchema.safeParse({
        ...base,
        roles: [{ type: 'lower', jurisdiction: 'x', start_date: '2016-02-30' }],
      }).success,
    ).toBe(false);
    expect(peopleRepoPersonSchema.safeParse({ ...base, id: 'ocd-person/nope' }).success).toBe(
      false,
    );
  });
});

describe('gitHubContentsListingSchema (recorded listings, trimmed)', () => {
  it.each(INDIANA_PEOPLE_DIRECTORIES)('%s parses', (directory) => {
    const listing = gitHubContentsListingSchema.parse(
      JSON.parse(recordedBody(peopleRepoListingUrl(PEOPLE_REPO_FIXTURE_COMMIT, directory))),
    );
    expect(listing.length).toBeGreaterThan(0);
    expect(listing.every((entry) => entry.type === 'file')).toBe(true);
    expect(listing.every((entry) => entry.path === `${directory}/${entry.name}`)).toBe(true);
  });

  it('refuses an entry type it does not know', () => {
    expect(
      gitHubContentsListingSchema.safeParse([{ type: 'blob', name: 'a.yml', path: 'x/a.yml' }])
        .success,
    ).toBe(false);
  });
});

describe('PERSON_FILE_NAME_PATTERN', () => {
  it.each([
    ['Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml', '38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd'],
    // Real double dashes at d69af5a3.
    [
      'Jeff--Gahan-5e40d697-f899-4c2d-95e2-96d188c07636.yml',
      '5e40d697-f899-4c2d-95e2-96d188c07636',
    ],
    [
      'Joseph-Sayler--b2346dbb-77da-4170-b66a-cceb3b72c535.yml',
      'b2346dbb-77da-4170-b66a-cceb3b72c535',
    ],
  ])('reads the uuid of %s', (fileName, uuid) => {
    expect(PERSON_FILE_NAME_PATTERN.exec(fileName)?.groups?.['uuid']).toBe(uuid);
  });

  it.each([
    'Mark-Genda.yml',
    'Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yaml',
    '38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml',
    'Mark-Genda-38CA634D-bbf0-42f3-bf01-4d6cdcb84bbd.yml',
  ])('refuses %s', (fileName) => {
    expect(PERSON_FILE_NAME_PATTERN.test(fileName)).toBe(false);
  });
});

describe('GIT_COMMIT_SHA_PATTERN', () => {
  it('accepts the default commit and refuses short or upper-case SHAs', () => {
    expect(GIT_COMMIT_SHA_PATTERN.test(OPENSTATES_PEOPLE_DEFAULT_COMMIT)).toBe(true);
    expect(GIT_COMMIT_SHA_PATTERN.test('d69af5a3')).toBe(false);
    expect(GIT_COMMIT_SHA_PATTERN.test(OPENSTATES_PEOPLE_DEFAULT_COMMIT.toUpperCase())).toBe(false);
  });
});
