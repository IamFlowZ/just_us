/**
 * M2-17 tester: grouping keys must never merge distinct (printed name, from, to) triples, and the
 * flush must be a pure function of the accumulated groups (invented names only).
 */
import { describe, expect, it } from 'vitest';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import { VOTER_CHAMBER_CORRECTED_LOG_MESSAGE } from '../constants.js';
import type { VoterChamberCorrection } from '../map/map-vote.js';
import {
  addChamberCorrections,
  flushChamberCorrectionLog,
  listChamberCorrectionGroups,
  NO_CHAMBER_CORRECTION_GROUPS,
} from './chamber-correction-log.js';

function correction(overrides: Partial<VoterChamberCorrection>): VoterChamberCorrection {
  return {
    voteSourceId: 'in:2026:senate:rc:1',
    chamber: 'senate',
    votedOn: '2026-01-14',
    voterName: 'Invented',
    fromLegislator: 'from-one',
    toLegislator: 'to-one',
    ...overrides,
  };
}

describe('group keys never merge distinct triples', () => {
  it.each([
    [
      'delimiter characters in a name',
      { voterName: 'A","B' },
      { voterName: 'A', fromLegislator: 'B' },
    ],
    [
      'pipe-joined look-alikes',
      { voterName: 'a|b', fromLegislator: 'c' },
      { voterName: 'a', fromLegislator: 'b|c' },
    ],
    ['a null target versus the string "null"', { toLegislator: null }, { toLegislator: 'null' }],
    ['case differences', { voterName: 'johnson' }, { voterName: 'Johnson' }],
    ['trailing whitespace', { voterName: 'Johnson ' }, { voterName: 'Johnson' }],
  ] as const)('%s', (_name, left, right) => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction(left),
      correction(right),
    ]);
    expect(groups.size).toBe(2);
    expect(listChamberCorrectionGroups(groups).map((group) => group.count)).toEqual([1, 1]);
  });

  it('chamber, date and vote key differences do not split a group', () => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction({ voteSourceId: 'a', chamber: 'senate', votedOn: '2026-01-01' }),
      correction({ voteSourceId: 'b', chamber: 'house', votedOn: '2026-02-02' }),
    ]);
    expect(listChamberCorrectionGroups(groups)).toEqual([
      expect.objectContaining({ count: 2, exampleVoteKey: 'a' }),
    ]);
  });
});

describe('purity', () => {
  it('folding never mutates the earlier map, and nothing logs until a flush', () => {
    const first = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [correction({})]);
    const snapshot = JSON.stringify([...first.entries()]);
    const second = addChamberCorrections(first, [
      correction({}),
      correction({ voterName: 'Other' }),
    ]);
    expect(JSON.stringify([...first.entries()])).toBe(snapshot);
    expect(second).not.toBe(first);
    expect(NO_CHAMBER_CORRECTION_GROUPS.size).toBe(0);
  });

  it('an empty fold is a no-op and an empty flush logs nothing', () => {
    expect(addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [])).toBe(
      NO_CHAMBER_CORRECTION_GROUPS,
    );
    const capture = createCapturingLogger();
    flushChamberCorrectionLog(capture.logger, NO_CHAMBER_CORRECTION_GROUPS);
    expect(capture.records()).toEqual([]);
  });

  it('a flush writes exactly one warn per group, with exactly the five documented fields', () => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      ...Array.from({ length: 50 }, (_, index) => correction({ voteSourceId: `v${index}` })),
      correction({ toLegislator: null }),
    ]);
    const capture = createCapturingLogger();
    flushChamberCorrectionLog(capture.logger, groups);
    const lines = capture
      .records()
      .filter((line) => line.msg === VOTER_CHAMBER_CORRECTED_LOG_MESSAGE);
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => line.level)).toEqual([40, 40]);
    const fields = lines.map((line) =>
      Object.keys(line)
        .filter((key) =>
          [
            'voterName',
            'fromLegislator',
            'toLegislator',
            'count',
            'exampleVoteKey',
            'voteKey',
            'chamber',
            'votedOn',
          ].includes(key),
        )
        .toSorted(),
    );
    for (const keys of fields) {
      expect(keys).toEqual([
        'count',
        'exampleVoteKey',
        'fromLegislator',
        'toLegislator',
        'voterName',
      ]);
    }
    expect(
      lines.find((line) => JSON.stringify(line).includes('"toLegislator":"to-one"')),
    ).toMatchObject({
      count: 50,
      exampleVoteKey: 'v0',
    });
  });
});
