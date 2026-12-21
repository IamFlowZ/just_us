import { describe, expect, it } from 'vitest';
import type { PeopleRepoPerson } from '../client/people-repo-dtos.js';
import {
  fixtureFileRef,
  type PeopleRepoFixturePerson,
  recordedPersonText,
} from '../test-support/people-repo-fixtures.js';
import { mapPublishedRoles } from './map-published-roles.js';
import { parsePersonFile } from './parse-person-file.js';

const INDIANA = 'ocd-jurisdiction/country:us/state:in/government';

function recordedPerson(person: PeopleRepoFixturePerson): PeopleRepoPerson {
  const parsed = parsePersonFile(fixtureFileRef(person), recordedPersonText(person));
  if (parsed.kind !== 'parsed') {
    throw new Error(`fixture ${person} does not parse: ${parsed.detail}`);
  }
  return parsed.person;
}

function personWithRoles(roles: PeopleRepoPerson['roles']): PeopleRepoPerson {
  return { ...recordedPerson('genda'), roles };
}

describe('mapPublishedRoles', () => {
  it('maps lower to the house with a padded district code (Genda)', () => {
    expect(mapPublishedRoles(recordedPerson('genda'))).toEqual({
      roles: [{ chamber: 'house', districtCode: 'IN-HD-41', startOn: '2022-11-09', endOn: null }],
      ignoredRoles: 0,
      issues: [],
    });
  });

  it('maps upper to the senate, keeps file order, and keeps a closed role without a start (Ellington)', () => {
    expect(mapPublishedRoles(recordedPerson('ellington')).roles).toEqual([
      { chamber: 'senate', districtCode: 'IN-SD-39', startOn: '2026-11-04', endOn: null },
      { chamber: 'house', districtCode: 'IN-HD-62', startOn: null, endOn: '2022-11-09' },
    ]);
  });

  it('ignores and counts the secretary of state role; keeps the start-less House role (Sullivan)', () => {
    expect(mapPublishedRoles(recordedPerson('sullivan'))).toEqual({
      roles: [{ chamber: 'house', districtCode: 'IN-HD-78', startOn: null, endOn: '2021-03-16' }],
      ignoredRoles: 1,
      issues: [],
    });
  });

  it('maps every one of Mike Young’s four SD 35 roles', () => {
    expect(mapPublishedRoles(recordedPerson('young')).roles).toHaveLength(4);
  });

  it('ignores a legislative role of another jurisdiction, and a mayor', () => {
    const mapping = mapPublishedRoles(
      personWithRoles([
        {
          type: 'lower',
          jurisdiction: 'ocd-jurisdiction/country:us/state:oh/government',
          district: '4',
        },
        {
          type: 'mayor',
          jurisdiction: 'ocd-jurisdiction/country:us/state:in/place:gary/government',
        },
      ]),
    );
    expect(mapping).toEqual({ roles: [], ignoredRoles: 2, issues: [] });
  });

  it.each([
    ['0', 'lower'],
    ['101', 'lower'],
    ['51', 'upper'],
    ['4A', 'upper'],
  ])('reports district %s of a %s role as district-invalid', (district, type) => {
    const mapping = mapPublishedRoles(personWithRoles([{ type, jurisdiction: INDIANA, district }]));
    expect(mapping.roles).toEqual([]);
    expect(mapping.issues).toEqual([
      expect.objectContaining({ kind: 'district-invalid', roleType: type, district }),
    ]);
  });

  it('reports a legislative role without a district', () => {
    expect(
      mapPublishedRoles(personWithRoles([{ type: 'upper', jurisdiction: INDIANA }])).issues,
    ).toEqual([
      { kind: 'district-invalid', roleType: 'upper', district: null, reason: 'no district' },
    ]);
  });

  it('reports a role that starts after it ends; an equal start and end is a one-day role', () => {
    const mapping = mapPublishedRoles(
      personWithRoles([
        {
          type: 'upper',
          jurisdiction: INDIANA,
          district: '7',
          start_date: '2020-01-02',
          end_date: '2020-01-01',
        },
        {
          type: 'upper',
          jurisdiction: INDIANA,
          district: '8',
          start_date: '2020-01-01',
          end_date: '2020-01-01',
        },
      ]),
    );
    expect(mapping.issues).toEqual([
      {
        kind: 'start-after-end',
        districtCode: 'IN-SD-07',
        startOn: '2020-01-02',
        endOn: '2020-01-01',
      },
    ]);
    expect(mapping.roles).toEqual([
      { chamber: 'senate', districtCode: 'IN-SD-08', startOn: '2020-01-01', endOn: '2020-01-01' },
    ]);
  });

  it('does not treat an inherited property name as a role type', () => {
    expect(
      mapPublishedRoles(
        personWithRoles([{ type: 'toString', jurisdiction: INDIANA, district: '1' }]),
      ),
    ).toEqual({ roles: [], ignoredRoles: 1, issues: [] });
  });
});
