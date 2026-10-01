import { describe, expect, it } from 'vitest';
import { toVoteOption } from './vote-option.js';

describe('toVoteOption', () => {
  it.each([
    ['Yea', 'yes'],
    ['Aye', 'yes'],
    ['Nay', 'no'],
    ['No', 'no'],
    ['Present', 'present'],
    ['Not Voting', 'not_voting'],
    ['Guilty', 'yes'],
    ['Not Guilty', 'no'],
  ] as const)('%s → %s', (voteCast, option) => {
    expect(toVoteOption(voteCast)).toBe(option);
  });

  it('maps anything else to other', () => {
    for (const voteCast of ['yea', 'Excused', '', 'Present, Giving Live Pair', 'constructor']) {
      expect(toVoteOption(voteCast)).toBe('other');
    }
  });
});
