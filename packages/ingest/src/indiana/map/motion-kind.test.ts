import { describe, expect, it } from 'vitest';
import { MOTION_KINDS } from '../../common/motion-kind.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesBillRecord } from '../records/bill-record.js';
import {
  RECORDED_AT,
  type RecordedBillsPage,
  recordedBill,
  recordedBills,
} from '../test-support/recorded-fixtures.js';
import {
  classifyMotionKind,
  findRollCallAction,
  INDIANA_MOTION_KINDS,
  parseMotionKind,
} from './motion-kind.js';

function recordFromPage(page: RecordedBillsPage, identifier: string): OpenStatesBillRecord {
  const bill = recordedBills(page).find((candidate) => candidate.identifier === identifier);
  if (bill === undefined) {
    throw new Error(`No recorded ${identifier} on ${page}`);
  }
  return toBillRecordFromApi(bill, RECORDED_AT);
}

describe('parseMotionKind (motion text alone, the real 2026 vocabulary)', () => {
  it('maps onto the cross-source vocabulary', () => {
    expect(INDIANA_MOTION_KINDS).toEqual([
      'passage',
      'amendment',
      'concurrence',
      'conference_report',
      'other',
    ]);
  });

  it.each([
    // 397 of 689 2026 votes: final passage.
    ['HB 1065 - Niemeyer - 3rd Reading', 'passage'],
    ['SB 172 - Johnson T - 3rd Reading', 'passage'],
    // 129: second-reading roll calls are amendment votes.
    ['HB 1032 - Smaltz - 2nd Reading', 'amendment'],
    ['HB 1001 - Mishler - 2nd Reading', 'amendment'],
    // 161 name only the bill and sponsor; the text alone says nothing.
    ['HB 1032 - Smaltz', 'other'],
    ['SCR 1 - Bray', 'other'],
    ['SB 179 - Crider', 'other'],
    ['HB 1032', 'other'],
    ['Committee', 'other'],
    ['Committee Report - Wesco', 'other'],
    ['Postpone Indefinitely - Johnson B', 'other'],
  ] as const)('%j → %s', (motionText, kind) => {
    expect(parseMotionKind(motionText)).toBe(kind);
  });

  it.each([
    // Synthetic wordings that exercise the first-match precedence of the pattern table.
    ['Motion to concur in Conference Committee Report 1', 'conference_report'],
    ['HB 1001 - Mishler - CCR 1', 'conference_report'],
    ['Motion to concur in Senate amendments', 'concurrence'],
    ['HB 1001 - concurred - 3rd Reading', 'concurrence'],
    ['Third reading as amended', 'passage'],
    ['HB 1001 - 2nd Reading - Amendment 3', 'amendment'],
    ['Amendment #5 (Pierce M)', 'amendment'],
  ] as const)('precedence (synthetic): %j → %s', (motionText, kind) => {
    expect(parseMotionKind(motionText)).toBe(kind);
  });
});

describe('classifyMotionKind', () => {
  it('prefers the motion text when it names the stage', () => {
    expect(
      classifyMotionKind({
        motionText: 'HB 1065 - Niemeyer - 3rd Reading',
        rollCallActionDescription: 'Third reading: passed; Roll Call 231: yeas 47, nays 1',
      }),
    ).toEqual({ kind: 'passage', basis: 'motion-text' });
  });

  // Real 2026 action texts (the recorded fixtures, else the 2026 bulk export: HB 1286, SB 224,
  // HB 1368, HB 1408), each paired with a real stage-less motion text.
  it.each([
    [
      'SB 246 - Freeman',
      'Senate concurred with House amendments; Roll Call 286: yeas 47, nays 0',
      'concurrence',
    ],
    [
      'SB 246 - Freeman',
      'House concurred with Senate amendments; Roll Call 376: yeas 95, nays 0',
      'concurrence',
    ],
    [
      'SB 246 - Freeman',
      'Rules Suspended. Senate concurred with House amendments; Roll Call 313: yeas 45, nays 4',
      'concurrence',
    ],
    ['SB 246 - Freeman', 'Concurrence defeated; Roll Call 399: yeas 48, nays 42', 'concurrence'],
    [
      'SB 179 - Crider',
      'Rules Suspended. Conference Committee Report 1: adopted by the Senate; Roll Call 321: yeas 45, nays 5',
      'conference_report',
    ],
    [
      'SB 179 - Crider',
      'Conference Committee Report 1: adopted by the House; Roll Call 400: yeas 93, nays 0',
      'conference_report',
    ],
    [
      'HB 1032 - Smaltz',
      'Amendment #5 (Pierce M) failed; Roll Call 10: yeas 27, nays 66',
      'amendment',
    ],
    ['HB 1032', 'Third reading: passed; Roll Call 28: yeas 57, nays 41', 'passage'],
  ] as const)(
    'reads the roll-call action when the motion text names no stage: %j + %j → %s',
    (motionText, rollCallActionDescription, kind) => {
      expect(classifyMotionKind({ motionText, rollCallActionDescription })).toEqual({
        kind,
        basis: 'roll-call-action',
      });
    },
  );

  it.each([
    'Appeal the ruling of the chair (Jackson C); ruling of the chair sustained Roll Call 7: yeas 64, nays 24',
    'Motion to postpone indefinitely, failed Roll Call 27: yeas 28, nays 65',
    'Committee report: do pass, adopted Roll Call 8: yeas 63, nays 24',
    'Rules Suspended. Committee report, adopted; Roll Call 419: yeas 63, nays 29',
    // A resolution adopted on second reading is neither an amendment vote nor, here, a guess.
    'Second reading: adopted Roll Call 165: yeas 86, nays 0',
    'First reading: adopted Roll Call 2: yeas 29, nays 19',
  ])('leaves procedural and resolution votes as other: %j', (rollCallActionDescription) => {
    expect(
      classifyMotionKind({ motionText: 'HB 1032 - Smaltz', rollCallActionDescription }),
    ).toEqual({ kind: 'other', basis: 'none' });
  });

  it('is other with no roll-call action', () => {
    expect(
      classifyMotionKind({ motionText: 'SCR 1 - Bray', rollCallActionDescription: null }),
    ).toEqual({
      kind: 'other',
      basis: 'none',
    });
  });
});

describe('findRollCallAction (recorded bills)', () => {
  it('finds the action citing the roll call on the vote date in the vote chamber', () => {
    const sb246 = recordFromPage('session-1', 'SB 246');
    expect(
      findRollCallAction(sb246.actions, { number: 286, chamber: 'senate', votedOn: '2026-02-25' })
        ?.description,
    ).toBe('Senate concurred with House amendments; Roll Call 286: yeas 47, nays 0');
  });

  it('tells the chambers apart: HB 1032 has a House and a Senate roll call 8', () => {
    const hb1032 = toBillRecordFromApi(recordedBill('HB 1032'), RECORDED_AT);
    expect(
      findRollCallAction(hb1032.actions, { number: 8, chamber: 'senate', votedOn: '2025-12-11' })
        ?.description,
    ).toBe('Third reading: defeated; Roll Call 8: yeas 19, nays 31');
    expect(
      findRollCallAction(hb1032.actions, { number: 8, chamber: 'house', votedOn: '2025-12-02' })
        ?.description,
    ).toBe('Committee report: do pass, adopted Roll Call 8: yeas 63, nays 24');
  });

  it('returns null on another date or in the other chamber', () => {
    const sb179 = recordFromPage('updated-since', 'SB 179');
    const reference = { number: 321, chamber: 'senate', votedOn: '2026-02-27' } as const;
    expect(findRollCallAction(sb179.actions, reference)?.description).toBe(
      'Rules Suspended. Conference Committee Report 1: adopted by the Senate; Roll Call 321: yeas 45, nays 5',
    );
    expect(findRollCallAction(sb179.actions, { ...reference, votedOn: '2026-02-26' })).toBeNull();
    expect(findRollCallAction(sb179.actions, { ...reference, chamber: 'house' })).toBeNull();
    expect(findRollCallAction(sb179.actions, { ...reference, number: 32 })).toBeNull();
  });

  it('returns null when two actions cite the same roll call (synthetic duplicate)', () => {
    const sb246 = recordFromPage('session-1', 'SB 246');
    const cited = sb246.actions.find((action) => action.description.includes('Roll Call 286'));
    if (cited === undefined) {
      throw new Error('fixture lost its roll-call action');
    }
    const actions = [...sb246.actions, { ...cited, order: 99 }];
    expect(
      findRollCallAction(actions, { number: 286, chamber: 'senate', votedOn: '2026-02-25' }),
    ).toBeNull();
  });
});

describe('INDIANA_MOTION_KINDS (M1-08)', () => {
  it('is a subset of the cross-source vocabulary', () => {
    for (const kind of INDIANA_MOTION_KINDS) {
      expect(MOTION_KINDS).toContain(kind);
    }
  });
});
