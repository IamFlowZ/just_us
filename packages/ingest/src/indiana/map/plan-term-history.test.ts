import type { Chamber, TermDateSource } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  fixtureFileRef,
  type PeopleRepoFixturePerson,
  recordedPersonText,
} from '../test-support/people-repo-fixtures.js';
import { mapPublishedRoles, type PublishedRoleMapping } from './map-published-roles.js';
import { parsePersonFile } from './parse-person-file.js';
import {
  type PersonTermPlan,
  type PlannedTerm,
  planPersonTermHistory,
  type StoredIndianaTerm,
  TERM_END_OUTCOMES,
  TERM_START_OUTCOMES,
  type TermHistorySubject,
} from './plan-term-history.js';

const LEGISLATOR_ID = 'legislator-1';

function mappingOf(person: PeopleRepoFixturePerson): PublishedRoleMapping {
  const parsed = parsePersonFile(fixtureFileRef(person), recordedPersonText(person));
  if (parsed.kind !== 'parsed') {
    throw new Error(`fixture ${person} does not parse`);
  }
  return mapPublishedRoles(parsed.person);
}

function stored(
  overrides: Partial<StoredIndianaTerm> & {
    readonly districtCode: string;
    readonly startOn: string;
  },
): StoredIndianaTerm {
  const chamber: Chamber = overrides.districtCode.startsWith('IN-SD') ? 'senate' : 'house';
  return {
    termId: `term-${overrides.districtCode}-${overrides.startOn}`,
    chamber,
    districtId: `district-${overrides.districtCode}`,
    party: 'Republican',
    endOn: null,
    startSource: 'derived',
    endSource: 'derived',
    ...overrides,
  };
}

function subject(terms: readonly StoredIndianaTerm[], slug = 'someone'): TermHistorySubject {
  return {
    legislatorId: LEGISLATOR_ID,
    personId: 'ocd-person/00000000-0000-0000-0000-000000000000',
    slug,
    isActive: true,
    terms,
  };
}

function planned(plan: PersonTermPlan): readonly PlannedTerm[] {
  if (plan.kind !== 'planned') {
    throw new Error(`expected a plan, got the conflict ${plan.conflict}: ${plan.detail}`);
  }
  return plan.terms;
}

function onlyTerm(plan: PersonTermPlan): PlannedTerm {
  const [term, ...others] = planned(plan);
  if (term === undefined || others.length > 0) {
    throw new Error('expected exactly one planned term');
  }
  return term;
}

function summary(term: PlannedTerm): Record<string, unknown> {
  return {
    startOutcome: term.startOutcome,
    endOutcome: term.endOutcome,
    write: term.write,
    startOn: term.next.startOn,
    endOn: term.next.endOn,
    startSource: term.next.startSource,
    endSource: term.next.endSource,
    refusedEndOn: term.refusedEndOn,
  };
}

function roleMapping(roles: PublishedRoleMapping['roles']): PublishedRoleMapping {
  return { roles, ignoredRoles: 0, issues: [] };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

describe('planPersonTermHistory: starts (recorded people)', () => {
  it('re-dates an open term earlier (Genda: 2025-11-18 → 2022-11-09) and keeps the end open and derived', () => {
    const genda = stored({ districtCode: 'IN-HD-41', startOn: '2025-11-18' });
    const term = onlyTerm(planPersonTermHistory(subject([genda]), mappingOf('genda')));
    expect(summary(term)).toEqual({
      startOutcome: 'redated',
      endOutcome: 'open',
      write: 'redate',
      startOn: '2022-11-09',
      endOn: null,
      startSource: 'published',
      endSource: 'derived',
      refusedEndOn: null,
    });
    expect(term.next).toMatchObject({
      legislatorId: LEGISLATOR_ID,
      districtId: genda.districtId,
      chamber: 'house',
      party: 'Republican',
    });
  });

  it('re-dates later and refuses a published end later than ours (McKinley)', () => {
    const mckinley = stored({
      districtCode: 'IN-SD-17',
      startOn: '2025-11-18',
      endOn: '2026-11-03',
    });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([mckinley]), mappingOf('mckinley')))),
    ).toEqual({
      startOutcome: 'redated',
      endOutcome: 'later-than-observed',
      write: 'redate',
      startOn: '2026-02-09',
      endOn: '2026-11-03',
      startSource: 'published',
      endSource: 'derived',
      refusedEndOn: '2026-12-16',
    });
  });

  it('keeps a start the role does not publish, and the end (Walker): no write', () => {
    const walker = stored({ districtCode: 'IN-SD-41', startOn: '2025-11-18', endOn: '2026-11-03' });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([walker]), mappingOf('walker')))),
    ).toEqual({
      startOutcome: 'unpublished',
      endOutcome: 'later-than-observed',
      write: 'none',
      startOn: '2025-11-18',
      endOn: '2026-11-03',
      startSource: 'derived',
      endSource: 'derived',
      refusedEndOn: '2026-12-16',
    });
  });

  it('confirms the senate term and leaves the house term without a published role (Davis, the mover)', () => {
    const house = stored({ districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-03' });
    const senate = stored({ districtCode: 'IN-SD-41', startOn: '2026-11-04' });
    const [houseTerm, senateTerm] = planned(
      planPersonTermHistory(subject([house, senate]), mappingOf('davis')),
    );
    expect(houseTerm && summary(houseTerm)).toEqual({
      startOutcome: 'no-published-role',
      endOutcome: 'no-published-role',
      write: 'none',
      startOn: '2025-11-18',
      endOn: '2026-11-03',
      startSource: 'derived',
      endSource: 'derived',
      refusedEndOn: null,
    });
    expect(senateTerm && summary(senateTerm)).toEqual({
      startOutcome: 'confirmed',
      endOutcome: 'open',
      write: 'update',
      startOn: '2026-11-04',
      endOn: null,
      startSource: 'published',
      endSource: 'derived',
      refusedEndOn: null,
    });
  });

  it('matches an open term only to the open role of the seat (Mike Young’s four SD 35 roles)', () => {
    const young = stored({ districtCode: 'IN-SD-35', startOn: '2025-11-18' });
    expect(onlyTerm(planPersonTermHistory(subject([young]), mappingOf('young'))).next.startOn).toBe(
      '2022-07-28',
    );
  });

  it('matches a closed term to the one role it overlaps (Young 2000–2022)', () => {
    const closed = stored({ districtCode: 'IN-SD-35', startOn: '2010-01-01', endOn: '2010-12-31' });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([closed]), mappingOf('young')))),
    ).toMatchObject({
      startOutcome: 'redated',
      startOn: '2000-11-08',
      endOutcome: 'later-than-observed',
      refusedEndOn: '2022-07-27',
    });
  });

  it('a closed term overlapping two roles of its seat is ambiguous (Craig Snow, HD 22)', () => {
    const snow = stored({ districtCode: 'IN-HD-22', startOn: '2021-06-01', endOn: '2023-01-01' });
    expect(summary(onlyTerm(planPersonTermHistory(subject([snow]), mappingOf('snow'))))).toEqual({
      startOutcome: 'ambiguous-role',
      endOutcome: 'ambiguous-role',
      write: 'none',
      startOn: '2021-06-01',
      endOn: '2023-01-01',
      startSource: 'derived',
      endSource: 'derived',
      refusedEndOn: null,
    });
  });

  it('two open roles of one seat make an open term ambiguous', () => {
    const term = stored({ districtCode: 'IN-HD-22', startOn: '2025-11-18' });
    const mapping = roleMapping([
      { chamber: 'house', districtCode: 'IN-HD-22', startOn: '2020-11-04', endOn: null },
      { chamber: 'house', districtCode: 'IN-HD-22', startOn: '2022-11-09', endOn: null },
    ]);
    expect(onlyTerm(planPersonTermHistory(subject([term]), mapping)).startOutcome).toBe(
      'ambiguous-role',
    );
  });

  it('a role in another chamber with the same number does not match', () => {
    const term = stored({ districtCode: 'IN-SD-41', startOn: '2025-11-18' });
    expect(onlyTerm(planPersonTermHistory(subject([term]), mappingOf('genda'))).startOutcome).toBe(
      'no-published-role',
    );
  });

  it('a missing role start counts as −∞ when matching a closed term (Ellington’s House role)', () => {
    const term = stored({ districtCode: 'IN-HD-62', startOn: '2018-01-01', endOn: '2022-11-08' });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([term]), mappingOf('ellington')))),
    ).toMatchObject({
      startOutcome: 'unpublished',
      endOutcome: 'later-than-observed',
      refusedEndOn: '2022-11-09',
      write: 'none',
    });
  });
});

describe('planPersonTermHistory: ends', () => {
  const seat = 'IN-SD-17';
  const role = (startOn: string | null, endOn: string | null) =>
    roleMapping([{ chamber: 'senate', districtCode: seat, startOn, endOn }]);

  it('takes a published end earlier than ours (a resignation)', () => {
    const term = stored({ districtCode: seat, startOn: '2016-12-20', endOn: '2026-11-03' });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([term]), role('2016-12-20', '2026-01-28')))),
    ).toEqual({
      startOutcome: 'confirmed',
      endOutcome: 'published',
      write: 'update',
      startOn: '2016-12-20',
      endOn: '2026-01-28',
      startSource: 'published',
      endSource: 'published',
      refusedEndOn: null,
    });
  });

  it('an equal end only flips the source to published', () => {
    const term = stored({ districtCode: seat, startOn: '2016-12-20', endOn: '2026-01-28' });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([term]), role('2016-12-20', '2026-01-28')))),
    ).toMatchObject({
      endOutcome: 'published',
      endOn: '2026-01-28',
      endSource: 'published',
      write: 'update',
    });
  });

  it('writes nothing for a term already matching the role (a re-run)', () => {
    const term = stored({
      districtCode: seat,
      startOn: '2016-12-20',
      endOn: '2026-01-28',
      startSource: 'published',
      endSource: 'published',
    });
    expect(
      onlyTerm(planPersonTermHistory(subject([term]), role('2016-12-20', '2026-01-28'))).write,
    ).toBe('none');
  });

  it('keeps our end when the matched role is still open (end unpublished)', () => {
    const term = stored({ districtCode: seat, startOn: '2025-11-18', endOn: '2026-11-03' });
    expect(
      summary(onlyTerm(planPersonTermHistory(subject([term]), role('2016-12-20', null)))),
    ).toMatchObject({
      startOutcome: 'redated',
      endOutcome: 'unpublished',
      endOn: '2026-11-03',
      endSource: 'derived',
      write: 'redate',
    });
  });

  it('keeps a previously published end and its source when the new role end is later', () => {
    const term = stored({
      districtCode: seat,
      startOn: '2016-12-20',
      endOn: '2026-01-28',
      startSource: 'published',
      endSource: 'published',
    });
    const term2 = onlyTerm(
      planPersonTermHistory(subject([term]), role('2016-12-20', '2026-12-16')),
    );
    expect(summary(term2)).toMatchObject({
      endOutcome: 'later-than-observed',
      endSource: 'published',
      write: 'none',
    });
  });

  it('an open stored term is "open" even when a closed role overlaps nothing open', () => {
    const term = stored({ districtCode: seat, startOn: '2025-11-18' });
    expect(
      onlyTerm(planPersonTermHistory(subject([term]), role('2016-12-20', '2026-01-28'))).endOutcome,
    ).toBe('no-published-role');
  });
});

describe('planPersonTermHistory: conflicts (nothing written)', () => {
  it('role-invalid: any mapping issue', () => {
    const plan = planPersonTermHistory(
      subject([stored({ districtCode: 'IN-HD-41', startOn: '2025-11-18' })]),
      {
        roles: [],
        ignoredRoles: 0,
        issues: [{ kind: 'district-invalid', roleType: 'lower', district: '0', reason: 'outside' }],
      },
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'role-invalid' });
  });

  it('role-claimed-twice: two stored terms matching one role', () => {
    const plan = planPersonTermHistory(
      subject([
        stored({ districtCode: 'IN-HD-41', startOn: '2023-01-01', endOn: '2023-06-30' }),
        stored({ districtCode: 'IN-HD-41', startOn: '2024-01-01', endOn: '2024-06-30' }),
      ]),
      mappingOf('genda'),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'role-claimed-twice' });
    expect(plan.kind === 'conflict' ? plan.detail : '').toContain(
      'IN-HD-41 2023-01-01..2023-06-30',
    );
  });

  it('start-after-end: a role (not from the mapper) whose start follows the end it publishes', () => {
    const plan = planPersonTermHistory(
      subject([stored({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: '2026-03-01' })]),
      roleMapping([
        { chamber: 'senate', districtCode: 'IN-SD-17', startOn: '2026-02-09', endOn: '2026-01-01' },
      ]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'start-after-end' });
  });

  it('overlap: a re-dated start that runs into another of the person’s terms', () => {
    const plan = planPersonTermHistory(
      subject([
        stored({ districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-03' }),
        stored({ districtCode: 'IN-SD-41', startOn: '2026-11-04' }),
      ]),
      roleMapping([
        { chamber: 'senate', districtCode: 'IN-SD-41', startOn: '2026-01-01', endOn: null },
      ]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'overlap' });
    expect(plan.kind === 'conflict' ? plan.detail : '').toBe(
      'the terms would become IN-HD-58 2025-11-18..2026-11-03 and IN-SD-41 2026-01-01..open, which overlap',
    );
  });

  it('touching ranges (one ends the day before the next starts) do not overlap', () => {
    const plan = planPersonTermHistory(
      subject([
        stored({ districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-03' }),
        stored({ districtCode: 'IN-SD-41', startOn: '2025-12-01' }),
      ]),
      roleMapping([
        { chamber: 'senate', districtCode: 'IN-SD-41', startOn: '2026-11-04', endOn: null },
      ]),
    );
    expect(plan.kind).toBe('planned');
  });

  it('inclusive bounds: an end equal to the other term’s start overlaps', () => {
    const plan = planPersonTermHistory(
      subject([
        stored({ districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-04' }),
        stored({ districtCode: 'IN-SD-41', startOn: '2026-11-05' }),
      ]),
      roleMapping([
        { chamber: 'senate', districtCode: 'IN-SD-41', startOn: '2026-11-04', endOn: null },
      ]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'overlap' });
  });
});

describe('planPersonTermHistory: shape', () => {
  it('a subject without terms is planned with no terms', () => {
    expect(planPersonTermHistory(subject([]), mappingOf('zay'))).toEqual({
      kind: 'planned',
      subject: subject([]),
      terms: [],
    });
  });

  it('never mutates its input', () => {
    const input = deepFreeze(
      subject([
        stored({ districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-03' }),
        stored({ districtCode: 'IN-SD-41', startOn: '2026-11-04' }),
      ]),
    );
    const mapping = deepFreeze(mappingOf('davis'));
    const before = JSON.stringify([input, mapping]);
    planPersonTermHistory(input, mapping);
    expect(JSON.stringify([input, mapping])).toBe(before);
  });

  it('covers every start and end outcome across the cases above', () => {
    const plans = [
      planPersonTermHistory(
        subject([stored({ districtCode: 'IN-HD-41', startOn: '2025-11-18' })]),
        mappingOf('genda'),
      ),
      planPersonTermHistory(
        subject([stored({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: '2026-11-03' })]),
        mappingOf('mckinley'),
      ),
      planPersonTermHistory(
        subject([stored({ districtCode: 'IN-SD-41', startOn: '2025-11-18', endOn: '2026-11-03' })]),
        mappingOf('walker'),
      ),
      planPersonTermHistory(
        subject([
          stored({ districtCode: 'IN-HD-58', startOn: '2025-11-18', endOn: '2026-11-03' }),
          stored({ districtCode: 'IN-SD-41', startOn: '2026-11-04' }),
        ]),
        mappingOf('davis'),
      ),
      planPersonTermHistory(
        subject([stored({ districtCode: 'IN-HD-22', startOn: '2021-06-01', endOn: '2023-01-01' })]),
        mappingOf('snow'),
      ),
      planPersonTermHistory(
        subject([stored({ districtCode: 'IN-SD-17', startOn: '2016-12-20', endOn: '2026-11-03' })]),
        roleMapping([
          {
            chamber: 'senate',
            districtCode: 'IN-SD-17',
            startOn: '2016-12-20',
            endOn: '2026-01-28',
          },
        ]),
      ),
      planPersonTermHistory(
        subject([stored({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: '2026-11-03' })]),
        roleMapping([
          { chamber: 'senate', districtCode: 'IN-SD-17', startOn: '2016-12-20', endOn: null },
        ]),
      ),
    ];
    const terms = plans.flatMap(planned);
    expect(new Set(terms.map((term) => term.startOutcome))).toEqual(new Set(TERM_START_OUTCOMES));
    expect(new Set(terms.map((term) => term.endOutcome))).toEqual(new Set(TERM_END_OUTCOMES));
    const sources: readonly TermDateSource[] = terms.map((term) => term.next.startSource);
    expect(new Set(sources)).toEqual(new Set(['derived', 'published']));
  });
});
