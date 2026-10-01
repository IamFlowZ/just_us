import { describe, expect, it } from 'vitest';
import {
  CVC_MEMBER_DATA_URL,
  cvcMemberDataUrl,
  formatPaddedVoteNumber,
  rollCallVoteUrl,
  senateVoteSourceId,
  voteMenuUrl,
} from './senate-gov-urls.js';

describe('senate.gov URLs', () => {
  it('pads vote numbers to five digits', () => {
    expect(formatPaddedVoteNumber(244)).toBe('00244');
    expect(formatPaddedVoteNumber(1)).toBe('00001');
    expect(formatPaddedVoteNumber(99_999)).toBe('99999');
  });

  it('rejects numbers five digits cannot hold', () => {
    for (const voteNumber of [0, -1, 100_000, 1.5, Number.NaN]) {
      expect(() => formatPaddedVoteNumber(voteNumber)).toThrow(RangeError);
    }
  });

  it('builds the menu, detail and cvc URLs', () => {
    expect(voteMenuUrl(119, 2).href).toBe(
      'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml',
    );
    expect(rollCallVoteUrl(119, 2, 244).href).toBe(
      'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml',
    );
    expect(rollCallVoteUrl(101, 1, 1).href).toBe(
      'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1011/vote_101_1_00001.xml',
    );
    expect(cvcMemberDataUrl().href).toBe(CVC_MEMBER_DATA_URL);
  });

  it('formats votes.source_id', () => {
    expect(senateVoteSourceId(119, 2, 123)).toBe('119-2-00123');
  });
});
