import { describe, expect, it } from 'vitest';
import {
  labelMajorityRequirement,
  labelMotionKind,
  labelVoteOption,
  MOTION_KIND_LABELS,
} from './vote-labels.js';

const KEY = 'openstates in:2026:house:rc:1 ocd-person/x';

describe('labelMotionKind', () => {
  it.each(Object.entries(MOTION_KIND_LABELS))('labels %s', (kind, label) => {
    expect(labelMotionKind(kind)).toBe(label);
  });

  it('omits null, other (all House votes and 22 Indiana ones, F9) and unknown kinds', () => {
    expect(labelMotionKind(null)).toBeNull();
    expect(labelMotionKind('other')).toBeNull();
    expect(labelMotionKind('veto_override')).toBeNull();
    expect(labelMotionKind('toString')).toBeNull();
  });
});

describe('labelMajorityRequirement', () => {
  it('names the stored requirements (F11)', () => {
    expect(labelMajorityRequirement('1/2')).toBe('Simple majority (1/2)');
    expect(labelMajorityRequirement('2/3')).toBe('Two-thirds (2/3)');
    expect(labelMajorityRequirement('3/5')).toBe('Three-fifths (3/5)');
  });

  it('prints an unknown requirement verbatim and omits a missing one', () => {
    expect(labelMajorityRequirement('QUORUM')).toBe('QUORUM');
    expect(labelMajorityRequirement(null)).toBeNull();
    expect(labelMajorityRequirement('  ')).toBeNull();
  });
});

describe('labelVoteOption', () => {
  it('writes every option in plain words, and a candidate as printed', () => {
    expect(labelVoteOption('yes', 'Yea', KEY)).toBe('Yes');
    expect(labelVoteOption('no', 'Nay', KEY)).toBe('No');
    expect(labelVoteOption('present', 'Present', KEY)).toBe('Present');
    expect(labelVoteOption('excused', 'excused', KEY)).toBe('Excused');
    expect(labelVoteOption('not_voting', 'Not Voting', KEY)).toBe('Did not vote');
    expect(labelVoteOption('other', 'Johnson (LA)', KEY)).toBe('Johnson (LA)');
  });
});
