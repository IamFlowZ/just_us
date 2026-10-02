/**
 * Acceptance tests for AC5 ("`motion_kind` parsed from `motion_text`") on the cross-source vocabulary
 * `passage | amendment | concurrence | conference_report | other` (Dakota's gate-1 answer: "map now"),
 * and the implementer's attack-list item "motion-kind fallback edge cases (two actions citing the same
 * roll call; none; a roll call cited by a committee action)" — the deviation where a motion text that
 * names no stage falls back to the bill action citing the same roll call (design docstring in
 * map/motion-kind.ts: real 2026 data cut 'other' from 163 to 22 this way).
 */
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesActionRecord } from '../records/bill-record.js';
import { recordedBill } from '../test-support/recorded-fixtures.js';
import {
  classifyMotionKind,
  findRollCallAction,
  INDIANA_MOTION_KINDS,
  parseMotionKind,
} from './motion-kind.js';

function action(overrides: Partial<OpenStatesActionRecord>): OpenStatesActionRecord {
  return {
    order: 1,
    date: '2026-02-24',
    description: 'An action',
    classification: [],
    organizationClassification: 'lower',
    raw: {},
    ...overrides,
  };
}

describe('parseMotionKind over motion_text alone (AC5)', () => {
  it('maps real 3rd-reading floor votes to passage', () => {
    expect(parseMotionKind('HB 1065 - Niemeyer - 3rd Reading')).toBe('passage');
    expect(parseMotionKind('HB 1032 - Smaltz - 3rd Reading')).toBe('passage');
    expect(parseMotionKind('SB 164 - Spencer - 3rd Reading')).toBe('passage');
  });

  it('maps real 2nd-reading (amendment stage) roll calls to amendment', () => {
    expect(parseMotionKind('HB 1032 - Smaltz - 2nd Reading')).toBe('amendment');
  });

  it('maps a bare amendment motion to amendment', () => {
    expect(parseMotionKind('Amendment #3 - Johnson B')).toBe('amendment');
  });

  it('maps a concurrence motion to concurrence', () => {
    expect(parseMotionKind('House concurred with Senate amendments')).toBe('concurrence');
  });

  it('maps a conference committee report motion to conference_report even though it mentions concurring', () => {
    // Precedence: conference_report before concurrence (a CCR motion can mention concurring).
    expect(parseMotionKind('Conference Committee Report 1 - concur - Brown')).toBe(
      'conference_report',
    );
    expect(parseMotionKind('CCR 1 adopted')).toBe('conference_report');
  });

  it('falls back to other for a bare bill-and-sponsor motion with no stage named', () => {
    // A real style observed upstream (per the source's own docstring): 'HB 1001 - Mishler'.
    expect(parseMotionKind('HB 1001 - Mishler')).toBe('other');
    expect(parseMotionKind('Postpone Indefinitely - Johnson B')).toBe('other');
  });

  it('every declared vocabulary member is reachable and the list matches the schema.md cross-source contract', () => {
    expect(INDIANA_MOTION_KINDS).toEqual([
      'passage',
      'amendment',
      'concurrence',
      'conference_report',
      'other',
    ]);
  });
});

describe('findRollCallAction: chamber- and date-scoped roll-call citation lookup (attack list)', () => {
  it('finds the one action on the same legislative date, same chamber, citing the roll call number', () => {
    const actions = [
      action({
        order: 1,
        date: '2025-12-05',
        description: 'First reading',
        organizationClassification: 'lower',
      }),
      action({
        order: 2,
        date: '2025-12-05',
        description: 'Third reading: passed; Roll Call 28: yeas 57, nays 41',
        organizationClassification: 'lower',
      }),
    ];
    const found = findRollCallAction(actions, {
      number: 28,
      chamber: 'house',
      votedOn: '2025-12-05',
    });
    expect(found?.order).toBe(2);
  });

  it('returns null when NO action cites the roll call at all', () => {
    const actions = [action({ description: 'First reading' })];
    const found = findRollCallAction(actions, {
      number: 999,
      chamber: 'house',
      votedOn: '2026-01-01',
    });
    expect(found).toBeNull();
  });

  it('returns null when TWO actions cite the same roll call (ambiguous, fails closed)', () => {
    const actions = [
      action({
        order: 1,
        date: '2026-02-24',
        description: 'Third reading: passed; Roll Call 231: yeas 47, nays 1',
        organizationClassification: 'upper',
      }),
      action({
        order: 2,
        date: '2026-02-24',
        description: 'Motion to reconsider Roll Call 231 filed',
        organizationClassification: 'upper',
      }),
    ];
    const found = findRollCallAction(actions, {
      number: 231,
      chamber: 'senate',
      votedOn: '2026-02-24',
    });
    expect(found).toBeNull();
  });

  it('returns null for a roll call cited only by a committee (or otherwise non-chamber) action', () => {
    const actions = [
      action({
        date: '2025-12-01',
        description: 'Committee report: do pass, adopted Roll Call 5: yeas 10, nays 2',
        organizationClassification: null,
      }),
    ];
    const inHouse = findRollCallAction(actions, {
      number: 5,
      chamber: 'house',
      votedOn: '2025-12-01',
    });
    const inSenate = findRollCallAction(actions, {
      number: 5,
      chamber: 'senate',
      votedOn: '2025-12-01',
    });
    expect(inHouse).toBeNull();
    expect(inSenate).toBeNull();
  });

  it('an executive-chamber action citing the number never matches a house or senate roll call', () => {
    const actions = [
      action({
        date: '2026-03-01',
        description: 'Signed by the Governor; Roll Call 12 referenced in the enrolled act',
        organizationClassification: 'executive',
      }),
    ];
    expect(
      findRollCallAction(actions, { number: 12, chamber: 'house', votedOn: '2026-03-01' }),
    ).toBeNull();
  });

  it('a same-numbered roll call in a DIFFERENT chamber does not cross-attribute (real HB 1032 data)', () => {
    // Real fact: HB 1032 has a Senate floor roll call numbered 8 (2025-12-11) AND a lower-chamber
    // committee action that separately cites "Roll Call 8" (numbers restart per chamber).
    const record = toBillRecordFromApi(recordedBill('HB 1032'), '2026-09-27T23:17:00.000Z');
    const committeeAction = record.actions.find(
      (candidate) =>
        candidate.organizationClassification === 'lower' &&
        /Roll Call 8\b/.test(candidate.description),
    );
    expect(committeeAction).toBeDefined();
    if (committeeAction === undefined) {
      return;
    }
    const legislativeDate = committeeAction.date.slice(0, 10);
    // Self-consistency: the same action, queried with its own real chamber and date, is found...
    expect(
      findRollCallAction(record.actions, { number: 8, chamber: 'house', votedOn: legislativeDate }),
    ).toBe(committeeAction);
    // ...but querying the real Senate roll call 8 (a different chamber, same number) finds nothing
    // that matches BOTH conditions, so the two "roll call 8"s are never conflated.
    expect(
      findRollCallAction(record.actions, {
        number: 8,
        chamber: 'senate',
        votedOn: legislativeDate,
      }),
    ).toBeNull();
  });
});

describe('classifyMotionKind: motion text first, then the roll-call action, else other (AC5 + attack list)', () => {
  it('uses the motion text when it already names a stage, ignoring the action entirely', () => {
    const result = classifyMotionKind({
      motionText: 'HB 1065 - Niemeyer - 3rd Reading',
      rollCallActionDescription: 'Amendment #1 failed',
    });
    expect(result).toEqual({ kind: 'passage', basis: 'motion-text' });
  });

  it('falls back to a concurrence action when the motion text names no stage (real docstring example)', () => {
    const result = classifyMotionKind({
      motionText: 'HB 1065 - Niemeyer',
      rollCallActionDescription:
        'House concurred with Senate amendments; Roll Call 312: yeas 90, nays 5',
    });
    expect(result).toEqual({ kind: 'concurrence', basis: 'roll-call-action' });
  });

  it('falls back to a conference-report action when the motion text names no stage (real docstring example)', () => {
    const result = classifyMotionKind({
      motionText: 'HB 1032 - Smaltz',
      rollCallActionDescription:
        'Conference Committee Report 1: adopted by the Senate; Roll Call 283: yeas 40, nays 10',
    });
    expect(result).toEqual({ kind: 'conference_report', basis: 'roll-call-action' });
  });

  it('falls back to other, basis none, when there is no matching action (attack list: "none")', () => {
    const result = classifyMotionKind({
      motionText: 'HB 1001 - Mishler',
      rollCallActionDescription: null,
    });
    expect(result).toEqual({ kind: 'other', basis: 'none' });
  });

  it('falls back to other when the only candidate action is an unresolvable committee stage', () => {
    // "Second reading: adopted" alone is neither an amendment classification nor a guess (per the
    // module's own restricted ROLL_CALL_ACTION_MOTION_KIND_PATTERNS, which requires "amendment #n").
    const result = classifyMotionKind({
      motionText: 'HR 12 - procedural',
      rollCallActionDescription: 'Second reading: adopted',
    });
    expect(result).toEqual({ kind: 'other', basis: 'none' });
  });
});
