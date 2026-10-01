import { describe, expect, it } from 'vitest';
import {
  assembleLegislatorLookup,
  type CurrentLegislator,
  type DistrictSummary,
  type DistrictsBySeat,
  isRosterComplete,
  listCurrentLegislators,
  listRepresentations,
} from './assemble-legislator-lookup.js';

function district(
  overrides: Partial<DistrictSummary> & Pick<DistrictSummary, 'id' | 'code'>,
): DistrictSummary {
  return {
    name: overrides.code,
    level: 'state',
    chamber: 'house',
    number: 1,
    censusGeoid: null,
    cycle: '2022',
    ...overrides,
  };
}

const DISTRICTS: DistrictsBySeat = {
  congressional: district({
    id: 'd-cd',
    code: 'IN-CD-07',
    level: 'federal',
    chamber: 'house',
    number: 7,
  }),
  usSenate: district({
    id: 'd-sen',
    code: 'IN-US-SEN',
    level: 'federal',
    chamber: 'senate',
    number: null,
  }),
  stateSenate: district({
    id: 'd-sd',
    code: 'IN-SD-46',
    level: 'state',
    chamber: 'senate',
    number: 46,
  }),
  stateHouse: district({
    id: 'd-hd',
    code: 'IN-HD-97',
    level: 'state',
    chamber: 'house',
    number: 97,
  }),
};

function legislator(
  overrides: Partial<CurrentLegislator> & Pick<CurrentLegislator, 'legislatorId'>,
): CurrentLegislator {
  return {
    slug: overrides.legislatorId,
    displayName: overrides.legislatorId,
    party: null,
    level: 'state',
    chamber: 'house',
    termStartOn: '2025-01-03',
    termEndOn: null,
    ...overrides,
  };
}

const FULL_ROSTER = new Map<string, ReadonlyArray<CurrentLegislator>>([
  ['d-cd', [legislator({ legislatorId: 'rep', level: 'federal' })]],
  [
    'd-sen',
    [
      legislator({ legislatorId: 'young', displayName: 'Todd Young', termStartOn: '2023-01-03' }),
      legislator({ legislatorId: 'banks', displayName: 'Jim Banks', termStartOn: '2025-01-03' }),
    ],
  ],
  ['d-sd', [legislator({ legislatorId: 'senator', chamber: 'senate' })]],
  ['d-hd', [legislator({ legislatorId: 'representative' })]],
]);

function assemble(legislatorsByDistrictId: ReadonlyMap<string, ReadonlyArray<CurrentLegislator>>) {
  return assembleLegislatorLookup({
    districts: DISTRICTS,
    legislatorsByDistrictId,
    asOfDate: '2026-09-27',
    cycle: '2022',
  });
}

describe('assembleLegislatorLookup', () => {
  it('groups legislators into the four seats with their seat counts', () => {
    const lookup = assemble(FULL_ROSTER);
    expect(lookup.asOfDate).toBe('2026-09-27');
    expect(lookup.cycle).toBe('2022');
    expect(lookup.representations.congressional).toMatchObject({
      seat: 'congressional',
      district: DISTRICTS.congressional,
      seatCount: 1,
    });
    expect(lookup.representations.usSenate.seatCount).toBe(2);
    expect(lookup.representations.usSenate.legislators).toHaveLength(2);
    expect(
      lookup.representations.stateHouse.legislators.map((entry) => entry.legislatorId),
    ).toEqual(['representative']);
  });

  it('orders by most recent term start, then by name, whatever the input order', () => {
    const shuffled = new Map(FULL_ROSTER);
    shuffled.set('d-hd', [
      legislator({ legislatorId: 'b', displayName: 'Bea', termStartOn: '2024-11-06' }),
      legislator({ legislatorId: 'a', displayName: 'Abe', termStartOn: '2024-11-06' }),
      legislator({ legislatorId: 'c', displayName: 'Cy', termStartOn: '2026-09-27' }),
    ]);
    const names = assemble(shuffled).representations.stateHouse.legislators.map(
      (entry) => entry.displayName,
    );
    expect(names).toEqual(['Cy', 'Abe', 'Bea']);
    expect(
      assemble(FULL_ROSTER).representations.usSenate.legislators.map((entry) => entry.displayName),
    ).toEqual(['Jim Banks', 'Todd Young']);
  });

  it('keeps a vacancy as an empty list and an overlap as every term, never deduplicated', () => {
    const vacancy = new Map(FULL_ROSTER);
    vacancy.delete('d-hd');
    expect(assemble(vacancy).representations.stateHouse.legislators).toEqual([]);

    const sameLegislatorTwice = new Map(FULL_ROSTER);
    sameLegislatorTwice.set('d-sd', [
      legislator({ legislatorId: 'senator', termStartOn: '2022-11-09' }),
      legislator({ legislatorId: 'senator', termStartOn: '2026-11-04' }),
    ]);
    expect(assemble(sameLegislatorTwice).representations.stateSenate.legislators).toHaveLength(2);
  });

  it('ignores legislators of districts outside the four', () => {
    const extra = new Map(FULL_ROSTER);
    extra.set('d-elsewhere', [legislator({ legislatorId: 'stranger' })]);
    expect(
      listCurrentLegislators(assemble(extra)).map((entry) => entry.legislatorId),
    ).not.toContain('stranger');
  });

  it('returns frozen data', () => {
    const lookup = assemble(FULL_ROSTER);
    expect(Object.isFrozen(lookup)).toBe(true);
    expect(Object.isFrozen(lookup.representations)).toBe(true);
    expect(Object.isFrozen(lookup.representations.usSenate)).toBe(true);
    expect(Object.isFrozen(lookup.representations.usSenate.legislators)).toBe(true);
  });
});

describe('listRepresentations and listCurrentLegislators', () => {
  it('lists the seats in display order', () => {
    expect(listRepresentations(assemble(FULL_ROSTER)).map((entry) => entry.seat)).toEqual([
      'congressional',
      'usSenate',
      'stateSenate',
      'stateHouse',
    ]);
  });

  it('lists the five legislators of a complete roster in seat order', () => {
    expect(
      listCurrentLegislators(assemble(FULL_ROSTER)).map((entry) => entry.legislatorId),
    ).toEqual(['rep', 'banks', 'young', 'senator', 'representative']);
  });
});

describe('isRosterComplete', () => {
  const withSeat = (
    districtId: string,
    count: number,
  ): ReadonlyMap<string, ReadonlyArray<CurrentLegislator>> => {
    const roster = new Map(FULL_ROSTER);
    roster.set(
      districtId,
      Array.from({ length: count }, (_, index) =>
        legislator({ legislatorId: `${districtId}-${index}` }),
      ),
    );
    return roster;
  };

  it.each([
    ['a full roster (1 + 2 + 1 + 1)', FULL_ROSTER, true],
    ['a House vacancy', withSeat('d-hd', 0), false],
    ['two current state representatives', withSeat('d-hd', 2), false],
    ['one US senator', withSeat('d-sen', 1), false],
    ['three US senators', withSeat('d-sen', 3), false],
    ['no congressional member', withSeat('d-cd', 0), false],
    ['nobody at all', new Map(), false],
  ] as const)('%s → %s', (_title, roster, complete) => {
    expect(isRosterComplete(assemble(roster))).toBe(complete);
  });
});
