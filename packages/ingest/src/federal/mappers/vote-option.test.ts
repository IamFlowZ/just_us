import { describe, expect, it } from 'vitest';
import { toVoteOption, VOTE_CAST_OPTIONS } from './vote-option.js';

describe('toVoteOption', () => {
  it.each([
    ['Yea', 'yes'],
    ['Aye', 'yes'],
    ['Guilty', 'yes'],
    ['Nay', 'no'],
    ['No', 'no'],
    ['Not Guilty', 'no'],
    ['Present', 'present'],
    ['Not Voting', 'not_voting'],
    ['Johnson (LA)', 'other'],
    ['Jeffries', 'other'],
    ['yea', 'other'],
    ['constructor', 'other'],
    // Merged from M1-05's copy (deleted by M1-08).
    ['Excused', 'other'],
    ['', 'other'],
    ['Present, Giving Live Pair', 'other'],
  ] as const)('%s → %s', (cast, option) => {
    expect(toVoteOption(cast)).toBe(option);
  });

  it('has exactly the documented vocabulary', () => {
    expect(Object.keys(VOTE_CAST_OPTIONS).toSorted()).toEqual(
      ['Aye', 'Guilty', 'Nay', 'No', 'Not Guilty', 'Not Voting', 'Present', 'Yea'].toSorted(),
    );
  });
});
