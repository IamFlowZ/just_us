import { describe, expect, it } from 'vitest';
import { normalizePartyName } from './party.js';

describe('normalizePartyName', () => {
  it.each([
    ['Democratic', 'Democratic'],
    ['Democrat', 'Democratic'],
    ['republican', 'Republican'],
    [' Republican ', 'Republican'],
    ['Independent', 'Independent'],
    ['Libertarian', 'Libertarian'],
  ])('%s → %s (recognised)', (input, party) => {
    expect(normalizePartyName(input)).toEqual({ party, recognized: true });
  });

  it('passes anything else through, trimmed and unrecognised', () => {
    expect(normalizePartyName(' Green ')).toEqual({ party: 'Green', recognized: false });
    expect(normalizePartyName('')).toEqual({ party: '', recognized: false });
  });
});
