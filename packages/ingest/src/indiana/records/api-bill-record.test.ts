import { describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { RECORDED_AT, recordedBill } from '../test-support/recorded-fixtures.js';
import { toBillRecordFromApi, toVoteRecordFromApi } from './api-bill-record.js';

const hb1065: OpenStatesBillDto = recordedBill('HB 1065');

describe('toBillRecordFromApi (recorded HB 1065)', () => {
  const record = toBillRecordFromApi(hb1065, RECORDED_AT);

  it('copies the bill-level fields', () => {
    expect(record).toMatchObject({
      openstatesBillId: 'ocd-bill/ea6b8c9c-fd0b-4f51-87db-c6a8d56eed75',
      sessionIdentifier: '2026',
      identifier: 'HB 1065',
      title: 'Ban on gratuities for public officials.',
      classification: ['bill'],
      subjects: hb1065.subject,
      originOrganizationClassification: 'lower',
      updatedAt: '2026-07-09T05:09:41.999Z',
      openstatesUrl: 'https://openstates.org/in/bills/2026/HB1065/',
      fetchedAt: RECORDED_AT,
    });
    expect(record.sources).toEqual([
      { url: 'https://api.iga.in.gov/2026/bills/hb1065', note: 'API details' },
      { url: 'https://iga.in.gov/legislative/2026/bills/house/1065', note: '' },
    ]);
  });

  it('takes sponsor person ids from `person`', () => {
    expect(record.sponsorships[0]).toEqual({
      name: 'Harold Slager',
      classification: 'author',
      primary: true,
      entityType: 'person',
      personId: 'ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648',
    });
  });

  it('keeps each action with its organization classification and the action itself as raw', () => {
    const [first] = hb1065.actions;
    expect(record.actions[0]).toEqual({
      order: 0,
      date: '2025-12-05',
      description: 'Authored by Representative Slager',
      classification: [],
      organizationClassification: 'lower',
      raw: first,
    });
  });

  it('keeps versions with their links', () => {
    expect(record.versions[0]).toEqual({
      note: 'Engrossed House Bill (H)',
      date: '',
      links: [
        {
          url: 'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/HB1065.05.ENGS.pdf',
          mediaType: 'application/pdf',
        },
      ],
    });
  });

  it('turns every vote event into a vote record whose raw is the event itself', () => {
    expect(record.votes).toHaveLength(2);
    const [senateThirdReading] = record.votes ?? [];
    const [event] = hb1065.votes;
    expect(senateThirdReading).toMatchObject({
      openstatesVoteId: 'ocd-vote/6954e9c3-2d28-4846-8ec2-4f337a50f997',
      motionText: 'HB 1065 - Niemeyer - 3rd Reading',
      motionClassification: ['passage'],
      startDate: '2026-02-24T11:35:46-05:00',
      result: 'pass',
      organizationClassification: 'upper',
      counts: [
        { option: 'yes', value: 47 },
        { option: 'no', value: 1 },
        { option: 'excused', value: 2 },
        { option: 'not voting', value: 0 },
      ],
      sources: [
        {
          url: 'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/rollcalls/HB1065.231_S.pdf',
          note: '',
        },
      ],
      raw: { adapter: 'openstates-api-v3', payload: event },
    });
    expect(senateThirdReading?.positions).toHaveLength(50);
  });

  it('takes voter person ids from `voter`, null when upstream could not resolve the name', () => {
    const [senateThirdReading] = record.votes ?? [];
    const byName = new Map(
      senateThirdReading?.positions.map((position) => [position.voterName, position]),
    );
    expect(byName.get('Jackson, L')).toEqual({
      option: 'yes',
      voterName: 'Jackson, L',
      voterPersonId: null,
    });
    expect(byName.get('Walker G')?.voterPersonId).toBe(
      'ocd-person/0bee6f8c-db8b-4e92-8bd4-799c71c55c2c',
    );
  });

  it('carries the digest abstract as received (M2-11)', () => {
    expect(record.abstracts).toEqual([
      {
        abstract:
          'Provides that a person who knowingly or intentionally violates a specified provision by commingling the funds of a committee with the personal funds of an officer, a member, or an associate of the committee commits a Class A misdemeanor. Enhances the penalty to a Level 6 felony if a person commingles at least $50,000 of committee funds.',
        note: 'Digest',
      },
    ]);
  });

  it('keeps the bill without `votes` as the raw payload', () => {
    expect(record.raw.adapter).toBe('openstates-api-v3');
    expect(record.raw.payload).not.toHaveProperty('votes');
    expect(record.raw.payload).toMatchObject({ id: hb1065.id, actions: hb1065.actions });
  });
});

describe('toVoteRecordFromApi (synthetic edits)', () => {
  const [event] = hb1065.votes;

  it('treats a missing motion_classification as empty', () => {
    if (event === undefined) {
      throw new Error('fixture lost votes');
    }
    expect(
      toVoteRecordFromApi({ ...event, motion_classification: null }).motionClassification,
    ).toEqual([]);
  });

  it('defaults a missing source note to the empty string', () => {
    if (event === undefined) {
      throw new Error('fixture lost votes');
    }
    const sources = event.sources.map(({ note: _note, ...source }) => source);
    expect(
      toVoteRecordFromApi({ ...event, sources }).sources.every((source) => source.note === ''),
    ).toBe(true);
  });
});

describe('toBillRecordFromApi (synthetic edits)', () => {
  it('gives a sponsor without `person` a null person id', () => {
    const [author, ...rest] = hb1065.sponsorships;
    if (author === undefined) {
      throw new Error('fixture lost sponsorships');
    }
    const { person: _person, ...withoutPerson } = author;
    const record = toBillRecordFromApi(
      { ...hb1065, sponsorships: [withoutPerson, ...rest] },
      RECORDED_AT,
    );
    expect(record.sponsorships[0]?.personId).toBeNull();
  });

  it('turns an empty abstracts list into an empty (provided) set, and a missing note into ""', () => {
    expect(toBillRecordFromApi({ ...hb1065, abstracts: [] }, RECORDED_AT).abstracts).toEqual([]);
    const [digest] = hb1065.abstracts;
    if (digest === undefined) {
      throw new Error('fixture lost its abstract');
    }
    const { note: _note, ...withoutNote } = digest;
    expect(
      toBillRecordFromApi({ ...hb1065, abstracts: [withoutNote] }, RECORDED_AT).abstracts,
    ).toEqual([{ abstract: digest.abstract, note: '' }]);
  });

  it('turns an empty vote list into an empty (authoritative) vote set, not null', () => {
    expect(toBillRecordFromApi({ ...hb1065, votes: [] }, RECORDED_AT).votes).toEqual([]);
  });
});
