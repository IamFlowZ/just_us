/**
 * M2-17 tester: boundary and adversarial cases for the pure term-history planner, derived from the
 * design's rules (§4.3), not from the implementer's tests. Roles are hand-built values; no fixture
 * is edited.
 */
import type { Chamber, TermDateSource } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import type { PublishedRole, PublishedRoleMapping } from './map-published-roles.js';
import {
  type PersonTermPlan,
  type PlannedTerm,
  planPersonTermHistory,
  type StoredIndianaTerm,
  type TermHistorySubject,
} from './plan-term-history.js';

function role(input: {
  readonly districtCode: string;
  readonly startOn: string | null;
  readonly endOn: string | null;
}): PublishedRole {
  const chamber: Chamber = input.districtCode.startsWith('IN-SD') ? 'senate' : 'house';
  return { chamber, ...input };
}

function mapping(roles: readonly PublishedRole[]): PublishedRoleMapping {
  return { roles, ignoredRoles: 0, issues: [] };
}

function stored(input: {
  readonly districtCode: string;
  readonly startOn: string;
  readonly endOn?: string | null;
  readonly startSource?: TermDateSource;
  readonly endSource?: TermDateSource;
}): StoredIndianaTerm {
  return {
    termId: `term-${input.districtCode}-${input.startOn}`,
    chamber: input.districtCode.startsWith('IN-SD') ? 'senate' : 'house',
    districtId: `district-${input.districtCode}`,
    districtCode: input.districtCode,
    party: 'Republican',
    startOn: input.startOn,
    endOn: input.endOn ?? null,
    startSource: input.startSource ?? 'derived',
    endSource: input.endSource ?? 'derived',
  };
}

function subjectOf(terms: readonly StoredIndianaTerm[]): TermHistorySubject {
  return {
    legislatorId: 'legislator-1',
    personId: 'ocd-person/00000000-0000-0000-0000-000000000001',
    slug: 'invented-person',
    isActive: true,
    terms,
  };
}

function plannedTerms(plan: PersonTermPlan): readonly PlannedTerm[] {
  if (plan.kind !== 'planned') {
    throw new Error(`expected a plan, got conflict ${plan.conflict}: ${plan.detail}`);
  }
  return plan.terms;
}

function only(plan: PersonTermPlan): PlannedTerm {
  const [term, ...rest] = plannedTerms(plan);
  if (term === undefined || rest.length > 0) {
    throw new Error('expected exactly one planned term');
  }
  return term;
}

describe('end-date guard: published end versus the stored (observed) end', () => {
  const STORED_END = '2026-11-03';
  const closed = stored({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: STORED_END });

  function planEnd(publishedEnd: string, storedTerm: StoredIndianaTerm = closed): PlannedTerm {
    return only(
      planPersonTermHistory(
        subjectOf([storedTerm]),
        mapping([role({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: publishedEnd })]),
      ),
    );
  }

  it('a published end equal to the stored end is taken and flips only the source', () => {
    const term = planEnd(STORED_END);
    expect(term.endOutcome).toBe('published');
    expect(term.next).toMatchObject({ endOn: STORED_END, endSource: 'published' });
    expect(term.write).toBe('update');
  });

  it('a published end one day later is refused: the stored end and its source stay', () => {
    const term = planEnd('2026-11-04');
    expect(term.endOutcome).toBe('later-than-observed');
    expect(term.refusedEndOn).toBe('2026-11-04');
    expect(term.next).toMatchObject({ endOn: STORED_END, endSource: 'derived' });
  });

  it('a published end one day earlier is taken', () => {
    const term = planEnd('2026-11-02');
    expect(term.endOutcome).toBe('published');
    expect(term.next).toMatchObject({ endOn: '2026-11-02', endSource: 'published' });
  });

  it('the 2026-12-16 filing-date case stays derived (start still confirmed, no end write)', () => {
    const term = planEnd('2026-12-16');
    expect(term.endOutcome).toBe('later-than-observed');
    expect(term.refusedEndOn).toBe('2026-12-16');
    expect(term.next).toMatchObject({ endOn: STORED_END, endSource: 'derived' });
    expect(term.startOutcome).toBe('confirmed');
  });

  it('the same 2026-12-16 end IS taken when the stored end is a later run-date end', () => {
    const term = planEnd('2026-12-16', { ...closed, endOn: '2026-12-31' });
    expect(term.endOutcome).toBe('published');
    expect(term.next.endOn).toBe('2026-12-16');
  });

  it('a stored published end that a newer commit moves later is refused, keeping the stored published end', () => {
    const term = planEnd('2026-11-10', { ...closed, endSource: 'published' });
    expect(term.endOutcome).toBe('later-than-observed');
    expect(term.next).toMatchObject({ endOn: STORED_END, endSource: 'published' });
  });

  it('a stored open term never takes a published end, whatever the role says', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([stored({ districtCode: 'IN-SD-17', startOn: '2025-11-18' })]),
        // The only role that can match an open term is itself open, so a role with an end is no match.
        mapping([role({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: '2026-01-01' })]),
      ),
    );
    expect(term.startOutcome).toBe('no-published-role');
    expect(term.next.endOn).toBeNull();
    expect(term.write).toBe('none');
  });

  it('a role without an end leaves a closed stored term as stored', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([closed]),
        mapping([role({ districtCode: 'IN-SD-17', startOn: '2025-11-18', endOn: null })]),
      ),
    );
    expect(term.endOutcome).toBe('unpublished');
    expect(term.next).toMatchObject({ endOn: STORED_END, endSource: 'derived' });
  });
});

describe('matching a closed term is inclusive on both ends', () => {
  const closed = stored({ districtCode: 'IN-HD-10', startOn: '2025-11-18', endOn: '2026-11-03' });

  it('a role ending the day the stored term starts overlaps (one shared day)', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([closed]),
        mapping([role({ districtCode: 'IN-HD-10', startOn: '2020-01-01', endOn: '2025-11-18' })]),
      ),
    );
    expect(term.startOutcome).not.toBe('no-published-role');
  });

  it('a role ending the day before the stored term starts is no match', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([closed]),
        mapping([role({ districtCode: 'IN-HD-10', startOn: '2020-01-01', endOn: '2025-11-17' })]),
      ),
    );
    expect(term.startOutcome).toBe('no-published-role');
    expect(term.write).toBe('none');
  });

  it('a role starting the day the stored term ends matches; the day after does not', () => {
    const touching = only(
      planPersonTermHistory(
        subjectOf([closed]),
        mapping([role({ districtCode: 'IN-HD-10', startOn: '2026-11-03', endOn: null })]),
      ),
    );
    expect(touching.startOutcome).not.toBe('no-published-role');
    const after = only(
      planPersonTermHistory(
        subjectOf([closed]),
        mapping([role({ districtCode: 'IN-HD-10', startOn: '2026-11-04', endOn: null })]),
      ),
    );
    expect(after.startOutcome).toBe('no-published-role');
  });

  it('a same-district role in the wrong chamber code never matches', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([closed]),
        mapping([role({ districtCode: 'IN-SD-10', startOn: '2025-11-18', endOn: '2026-11-03' })]),
      ),
    );
    expect(term.startOutcome).toBe('no-published-role');
  });
});

describe('inclusive overlap between the resulting terms of one person', () => {
  const houseClosed = stored({
    districtCode: 'IN-HD-58',
    startOn: '2025-11-18',
    endOn: '2026-11-03',
  });
  const senateOpen = stored({ districtCode: 'IN-SD-41', startOn: '2026-11-04' });
  const houseRole = role({
    districtCode: 'IN-HD-58',
    startOn: '2025-11-18',
    endOn: '2026-11-03',
  });

  it('terms that end on 2026-11-03 and start on 2026-11-04 do not overlap', () => {
    const plan = planPersonTermHistory(
      subjectOf([houseClosed, senateOpen]),
      mapping([houseRole, role({ districtCode: 'IN-SD-41', startOn: '2026-11-04', endOn: null })]),
    );
    expect(plan.kind).toBe('planned');
  });

  it('a re-date to the day the other term ends overlaps (inclusive) and writes nothing', () => {
    const plan = planPersonTermHistory(
      subjectOf([houseClosed, senateOpen]),
      mapping([houseRole, role({ districtCode: 'IN-SD-41', startOn: '2026-11-03', endOn: null })]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'overlap' });
  });

  it('a re-date far into the other term overlaps', () => {
    const plan = planPersonTermHistory(
      subjectOf([houseClosed, senateOpen]),
      mapping([houseRole, role({ districtCode: 'IN-SD-41', startOn: '2026-01-01', endOn: null })]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'overlap' });
  });

  it('an overlap already present in the stored terms (neither re-dated) is still a conflict', () => {
    const plan = planPersonTermHistory(
      subjectOf([
        stored({ districtCode: 'IN-HD-22', startOn: '2025-11-18' }),
        stored({ districtCode: 'IN-HD-18', startOn: '2025-11-18' }),
      ]),
      mapping([]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'overlap' });
  });
});

describe('conflicts and invalid input', () => {
  it('a re-date that lands after the taken (earlier) end is start-after-end and writes nothing', () => {
    const plan = planPersonTermHistory(
      subjectOf([stored({ districtCode: 'IN-HD-10', startOn: '2025-11-18', endOn: '2026-11-03' })]),
      // Hand-built (the mapper would reject it): start 2026-07-01, end 2026-06-30.
      mapping([role({ districtCode: 'IN-HD-10', startOn: '2026-07-01', endOn: '2026-06-30' })]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'start-after-end' });
  });

  it('a one-day term (start equals end) is valid, not backwards', () => {
    const plan = planPersonTermHistory(
      subjectOf([stored({ districtCode: 'IN-HD-10', startOn: '2025-11-18', endOn: '2026-11-03' })]),
      mapping([role({ districtCode: 'IN-HD-10', startOn: '2026-06-30', endOn: '2026-06-30' })]),
    );
    expect(plan.kind).toBe('planned');
  });

  it('a mapping issue makes the person a role-invalid conflict even with nothing to match', () => {
    const plan = planPersonTermHistory(subjectOf([]), {
      roles: [],
      ignoredRoles: 0,
      issues: [
        { kind: 'district-invalid', roleType: 'lower', district: '101', reason: 'out of range' },
      ],
    });
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'role-invalid' });
  });

  it('one open role claimed by two stored open terms of one seat is role-claimed-twice', () => {
    const plan = planPersonTermHistory(
      subjectOf([
        stored({ districtCode: 'IN-SD-35', startOn: '2025-11-18' }),
        stored({ districtCode: 'IN-SD-35', startOn: '2026-11-04' }),
      ]),
      mapping([role({ districtCode: 'IN-SD-35', startOn: '2022-11-09', endOn: null })]),
    );
    expect(plan).toMatchObject({ kind: 'conflict', conflict: 'role-claimed-twice' });
  });

  it('two open roles for one open stored term are ambiguous: the term stays as stored', () => {
    const plan = planPersonTermHistory(
      subjectOf([stored({ districtCode: 'IN-SD-35', startOn: '2025-11-18' })]),
      mapping([
        role({ districtCode: 'IN-SD-35', startOn: '2022-11-09', endOn: null }),
        role({ districtCode: 'IN-SD-35', startOn: '2018-11-07', endOn: null }),
      ]),
    );
    const term = only(plan);
    expect(term.startOutcome).toBe('ambiguous-role');
    expect(term.endOutcome).toBe('ambiguous-role');
    expect(term.write).toBe('none');
    expect(term.next.startOn).toBe('2025-11-18');
  });
});

describe('start rules', () => {
  const open = stored({ districtCode: 'IN-HD-41', startOn: '2025-11-18' });

  it('a derived start equal to the published start is confirmed and only the source flips', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([open]),
        mapping([role({ districtCode: 'IN-HD-41', startOn: '2025-11-18', endOn: null })]),
      ),
    );
    expect(term.startOutcome).toBe('confirmed');
    expect(term.write).toBe('update');
    expect(term.next.startSource).toBe('published');
  });

  it('an already-published equal start is a no-write confirmation (idempotent)', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([{ ...open, startSource: 'published' }]),
        mapping([role({ districtCode: 'IN-HD-41', startOn: '2025-11-18', endOn: null })]),
      ),
    );
    expect(term.write).toBe('none');
  });

  it('a newer commit that moves a published start re-dates it again', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([{ ...open, startOn: '2022-11-09', startSource: 'published' }]),
        mapping([role({ districtCode: 'IN-HD-41', startOn: '2022-11-08', endOn: null })]),
      ),
    );
    expect(term.startOutcome).toBe('redated');
    expect(term.write).toBe('redate');
    expect(term.next).toMatchObject({ startOn: '2022-11-08', startSource: 'published' });
  });

  it('a role without a start keeps the stored start and its source (a published start never reverts)', () => {
    const term = only(
      planPersonTermHistory(
        subjectOf([{ ...open, startOn: '2022-11-09', startSource: 'published' }]),
        mapping([role({ districtCode: 'IN-HD-41', startOn: null, endOn: null })]),
      ),
    );
    expect(term.startOutcome).toBe('unpublished');
    expect(term.next).toMatchObject({ startOn: '2022-11-09', startSource: 'published' });
    expect(term.write).toBe('none');
  });

  it('never mutates its inputs and returns a fresh result each call', () => {
    const subject = subjectOf([open]);
    const roles = mapping([role({ districtCode: 'IN-HD-41', startOn: '2022-11-09', endOn: null })]);
    const frozenSubject = JSON.stringify(subject);
    const frozenRoles = JSON.stringify(roles);
    const first = planPersonTermHistory(subject, roles);
    const second = planPersonTermHistory(subject, roles);
    expect(JSON.stringify(subject)).toBe(frozenSubject);
    expect(JSON.stringify(roles)).toBe(frozenRoles);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
  });
});
