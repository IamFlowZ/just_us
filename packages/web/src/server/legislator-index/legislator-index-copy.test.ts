import { describe, expect, it } from 'vitest';
import {
  indexDistrictLabel,
  indexPartyLabel,
  LEGISLATOR_INDEX_DESCRIPTION,
  LEGISLATOR_INDEX_PAGE_TITLE,
  memberCountSentence,
} from './legislator-index-copy.js';

describe('legislator index copy', () => {
  it('counts members in the singular and the plural', () => {
    expect(memberCountSentence(1)).toBe('1 member.');
    expect(memberCountSentence(2)).toBe('2 members.');
    expect(memberCountSentence(100)).toBe('100 members.');
    expect(memberCountSentence(1204)).toBe('1,204 members.');
  });

  it('labels a U.S. Senate seat statewide and every other seat by district number', () => {
    const statewide = { name: 'Indiana (statewide, U.S. Senate)', number: null };
    expect(indexDistrictLabel('federal', 'senate', statewide)).toBe('statewide');
    expect(
      indexDistrictLabel('federal', 'house', {
        name: "Indiana's 7th congressional district",
        number: 7,
      }),
    ).toBe('District 7');
    expect(
      indexDistrictLabel('state', 'senate', { name: 'Indiana Senate District 41', number: 41 }),
    ).toBe('District 41');
    expect(
      indexDistrictLabel('state', 'house', { name: 'Indiana House District 100', number: 100 }),
    ).toBe('District 100');
  });

  it('falls back to the stored district name when the number is null', () => {
    expect(indexDistrictLabel('state', 'house', { name: 'At-large seat', number: null })).toBe(
      'At-large seat',
    );
    expect(
      indexDistrictLabel('federal', 'house', { name: 'At-large district', number: null }),
    ).toBe('At-large district');
  });

  it('prints the party as stored, or says it is not in our records', () => {
    expect(indexPartyLabel('Republican')).toBe('Republican');
    expect(indexPartyLabel(null)).toBe('Party not in our records');
  });

  it('keeps the page title short and the description one sentence', () => {
    expect(LEGISLATOR_INDEX_PAGE_TITLE).toBe('Indiana legislators');
    expect(LEGISLATOR_INDEX_DESCRIPTION.match(/\./g)).toHaveLength(1);
  });
});
