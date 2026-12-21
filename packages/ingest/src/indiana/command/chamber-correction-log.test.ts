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
    voteSourceId: 'in:2026:senate:rc:2',
    chamber: 'senate',
    votedOn: '2025-11-18',
    voterName: 'Johnson',
    fromLegislator: 'blake-johnson',
    toLegislator: 'tyler-johnson',
    ...overrides,
  };
}

describe('addChamberCorrections', () => {
  it('groups by (printed name, from, to), counts, and keeps the first vote key as the example', () => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction({ voteSourceId: 'in:2026:senate:rc:2' }),
      correction({ voteSourceId: 'in:2026:senate:rc:9', votedOn: '2026-01-14' }),
    ]);
    const again = addChamberCorrections(groups, [
      correction({ voteSourceId: 'in:2026:senate:rc:30' }),
    ]);
    expect(listChamberCorrectionGroups(again)).toEqual([
      {
        voterName: 'Johnson',
        fromLegislator: 'blake-johnson',
        toLegislator: 'tyler-johnson',
        count: 3,
        exampleVoteKey: 'in:2026:senate:rc:2',
      },
    ]);
  });

  it('keeps a null target (left unresolved) as its own group, and each part of the key distinct', () => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction({}),
      correction({ toLegislator: null }),
      correction({ fromLegislator: 'other-johnson' }),
      correction({ voterName: 'Johnson, T' }),
    ]);
    expect(groups.size).toBe(4);
    expect(listChamberCorrectionGroups(groups).map((group) => group.count)).toEqual([1, 1, 1, 1]);
  });

  it('never mutates its input map, and returns the same map for no corrections', () => {
    const first = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [correction({})]);
    const snapshot = JSON.stringify([...first]);
    const second = addChamberCorrections(first, [correction({}), correction({ voterName: 'X' })]);
    expect(JSON.stringify([...first])).toBe(snapshot);
    expect(NO_CHAMBER_CORRECTION_GROUPS.size).toBe(0);
    expect(second).not.toBe(first);
    expect(addChamberCorrections(first, [])).toBe(first);
  });

  it('a JSON key keeps names containing separators apart', () => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction({ voterName: 'a","b', fromLegislator: 'c' }),
      correction({ voterName: 'a', fromLegislator: 'b","c' }),
    ]);
    expect(groups.size).toBe(2);
  });
});

describe('listChamberCorrectionGroups', () => {
  it('sorts by printed name, from, then to with null last, by code unit', () => {
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction({ voterName: 'johnson' }),
      correction({ voterName: 'Johnson', toLegislator: null }),
      correction({ voterName: 'Johnson', toLegislator: 'tyler-johnson' }),
      correction({ voterName: 'Johnson', toLegislator: 'andy-johnson' }),
      correction({ voterName: 'Johnson', fromLegislator: 'a-johnson' }),
      correction({ voterName: 'Bassler' }),
    ]);
    expect(
      listChamberCorrectionGroups(groups).map((group) => [
        group.voterName,
        group.fromLegislator,
        group.toLegislator,
      ]),
    ).toEqual([
      ['Bassler', 'blake-johnson', 'tyler-johnson'],
      ['Johnson', 'a-johnson', 'tyler-johnson'],
      ['Johnson', 'blake-johnson', 'andy-johnson'],
      ['Johnson', 'blake-johnson', 'tyler-johnson'],
      ['Johnson', 'blake-johnson', null],
      ['johnson', 'blake-johnson', 'tyler-johnson'],
    ]);
  });
});

describe('flushChamberCorrectionLog', () => {
  it('writes one warn line per group with exactly the grouped fields', () => {
    const capturing = createCapturingLogger();
    const groups = addChamberCorrections(NO_CHAMBER_CORRECTION_GROUPS, [
      correction({}),
      correction({ voteSourceId: 'in:2026:senate:rc:3' }),
      correction({ voterName: 'Bassler', toLegislator: null }),
    ]);
    flushChamberCorrectionLog(capturing.logger, groups);
    const lines = capturing.records();
    expect(lines).toHaveLength(2);
    const fieldsOf = (line: Readonly<Record<string, unknown>>) => {
      const { level, time, pid, hostname, msg, ...fields } = line;
      return { level, msg, fields, hasTime: time !== undefined };
    };
    expect(lines.map(fieldsOf)).toEqual([
      {
        level: 40,
        msg: VOTER_CHAMBER_CORRECTED_LOG_MESSAGE,
        hasTime: true,
        fields: {
          voterName: 'Bassler',
          fromLegislator: 'blake-johnson',
          toLegislator: null,
          count: 1,
          exampleVoteKey: 'in:2026:senate:rc:2',
        },
      },
      {
        level: 40,
        msg: VOTER_CHAMBER_CORRECTED_LOG_MESSAGE,
        hasTime: true,
        fields: {
          voterName: 'Johnson',
          fromLegislator: 'blake-johnson',
          toLegislator: 'tyler-johnson',
          count: 2,
          exampleVoteKey: 'in:2026:senate:rc:2',
        },
      },
    ]);
  });

  it('writes nothing for no groups', () => {
    const capturing = createCapturingLogger();
    flushChamberCorrectionLog(capturing.logger, NO_CHAMBER_CORRECTION_GROUPS);
    expect(capturing.records()).toEqual([]);
  });
});
