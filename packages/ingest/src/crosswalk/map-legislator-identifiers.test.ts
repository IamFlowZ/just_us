import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../federal/senate/support/ingest-errors.js';
import { readFixtureJson } from '../federal/senate/testing/fixture-documents.js';
import { fixtureCvcMemberData } from '../federal/senate/testing/fixture-votes.js';
import {
  CONGRESS_LEGISLATORS_CURRENT_URL,
  type CurrentLegislators,
  currentLegislatorsSchema,
} from './congress-legislators-schema.js';
import {
  type CrosswalkIdentifierScheme,
  chooseFecCandidateId,
  type DesiredIdentifier,
  mapLegislatorIdentifiers,
} from './map-legislator-identifiers.js';

const IDS = {
  Y000064: 'id-young',
  B001299: 'id-banks',
  C001072: 'id-carson',
  S001188: 'id-stutzman',
  X999999: 'id-nobody',
} as const;

const currentLegislators: CurrentLegislators = readFixtureJson(
  new URL(CONGRESS_LEGISLATORS_CURRENT_URL),
  currentLegislatorsSchema,
);

function identifiersOf(
  desired: readonly DesiredIdentifier[],
  legislatorId: string,
): Partial<Record<CrosswalkIdentifierScheme, string>> {
  return Object.fromEntries(
    desired
      .filter((row) => row.legislatorId === legislatorId)
      .map((row) => [row.scheme, row.value]),
  );
}

describe('mapLegislatorIdentifiers (recorded cvc + congress-legislators)', () => {
  const mapping = mapLegislatorIdentifiers({
    legislatorIdsByBioguide: new Map(Object.entries(IDS)),
    cvcSenators: fixtureCvcMemberData(),
    currentLegislators,
  });

  it('gives Young every scheme, lis S391 from cvc', () => {
    expect(identifiersOf(mapping.desired, IDS.Y000064)).toEqual({
      bioguide: 'Y000064',
      lis: 'S391',
      govtrack: '412428',
      opensecrets: 'N00030670',
      fec: 'S6IN00191',
      wikidata: 'Q25483',
      wikipedia: 'Todd Young',
    });
  });

  it('gives Banks every scheme, lis S429', () => {
    expect(identifiersOf(mapping.desired, IDS.B001299)).toEqual({
      bioguide: 'B001299',
      lis: 'S429',
      govtrack: '412702',
      opensecrets: 'N00037185',
      fec: 'S4IN00196',
      wikidata: 'Q16146788',
      wikipedia: 'Jim Banks',
    });
  });

  it('gives a House member no lis, and the House FEC id', () => {
    expect(identifiersOf(mapping.desired, IDS.C001072)).toEqual({
      bioguide: 'C001072',
      govtrack: '412258',
      opensecrets: 'N00029513',
      fec: 'H8IN07184',
      wikidata: 'Q517649',
      wikipedia: 'André Carson',
    });
    expect(identifiersOf(mapping.desired, IDS.S001188).fec).toBe('H0IN03198');
  });

  it('reports a legislator found in neither file (bioguide still desired)', () => {
    expect(mapping.legislatorsWithoutSourceRecord).toEqual(['X999999']);
    expect(identifiersOf(mapping.desired, IDS.X999999)).toEqual({ bioguide: 'X999999' });
  });

  it('never creates people: senators without a legislator row get nothing', () => {
    expect(mapping.desired.some((row) => row.value === 'S428' || row.value === 'S440')).toBe(false);
    expect(new Set(mapping.desired.map((row) => row.legislatorId))).toEqual(
      new Set(Object.values(IDS)),
    );
  });

  it('orders rows by bioguide id, then scheme', () => {
    expect(mapping.desired.slice(0, 2)).toEqual([
      { legislatorId: IDS.B001299, scheme: 'bioguide', value: 'B001299' },
      { legislatorId: IDS.B001299, scheme: 'lis', value: 'S429' },
    ]);
    expect(mapping.lisDisagreements).toEqual([]);
  });
});

describe('mapLegislatorIdentifiers: cvc against congress-legislators', () => {
  it('lets cvc win a lis disagreement and reports it', () => {
    const altered = currentLegislators.map((record) =>
      record.id.bioguide === 'Y000064' ? { ...record, id: { ...record.id, lis: 'S999' } } : record,
    );
    const mapping = mapLegislatorIdentifiers({
      legislatorIdsByBioguide: new Map([['Y000064', IDS.Y000064]]),
      cvcSenators: fixtureCvcMemberData(),
      currentLegislators: altered,
    });
    expect(identifiersOf(mapping.desired, IDS.Y000064).lis).toBe('S391');
    expect(mapping.lisDisagreements).toEqual([
      { bioguideId: 'Y000064', cvc: 'S391', congressLegislators: 'S999' },
    ]);
  });

  it('falls back to congress-legislators when cvc lacks the senator', () => {
    const cvc = fixtureCvcMemberData();
    const withoutYoung = {
      ...cvc,
      senators: {
        ...cvc.senators,
        senator: cvc.senators.senator.filter((senator) => senator.bioguideId !== 'Y000064'),
      },
    };
    const mapping = mapLegislatorIdentifiers({
      legislatorIdsByBioguide: new Map([['Y000064', IDS.Y000064]]),
      cvcSenators: withoutYoung,
      currentLegislators,
    });
    expect(identifiersOf(mapping.desired, IDS.Y000064).lis).toBe('S391');
  });

  it('rejects a source file that lists a senator twice', () => {
    const cvc = fixtureCvcMemberData();
    const doubled = {
      ...cvc,
      senators: {
        ...cvc.senators,
        senator: [...cvc.senators.senator, ...cvc.senators.senator.slice(0, 1)],
      },
    };
    expect(() =>
      mapLegislatorIdentifiers({
        legislatorIdsByBioguide: new Map(),
        cvcSenators: doubled,
        currentLegislators,
      }),
    ).toThrow(SourceDataError);
    expect(() =>
      mapLegislatorIdentifiers({
        legislatorIdsByBioguide: new Map(),
        cvcSenators: cvc,
        currentLegislators: [...currentLegislators, ...currentLegislators.slice(0, 1)],
      }),
    ).toThrow(SourceDataError);
  });
});

describe('chooseFecCandidateId', () => {
  it.each([
    [['H0IN09070', 'S6IN00191'], 'sen', 'S6IN00191'],
    [['H6IN03229', 'S4IN00196'], 'sen', 'S4IN00196'],
    [['H0IN03198', 'S0IN00095'], 'rep', 'H0IN03198'],
    [['S1XX00001', 'S2XX00002'], 'sen', 'S2XX00002'],
    [['H1XX00001'], 'sen', 'H1XX00001'],
    [[], 'rep', null],
  ] as const)('%j for %s → %s', (fecIds, termType, expected) => {
    expect(chooseFecCandidateId(fecIds, termType)).toBe(expected);
  });
});
