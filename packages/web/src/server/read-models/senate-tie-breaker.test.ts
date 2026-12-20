import { describe, expect, it } from 'vitest';
import { loadStoredJson } from '../../testing/read-model-fixtures.js';
import { WEB_ERROR_CODES, WebStoredDataInvalidError } from '../errors.js';
import { parseSenateTieBreaker } from './senate-tie-breaker.js';

const recorded = loadStoredJson('senate-tie-breakers.json', 'tieBreakers');

describe('parseSenateTieBreaker', () => {
  it("reads the recorded Vice President's Yea (119-2-00009) as yes", () => {
    expect(
      parseSenateTieBreaker('senate_gov', recorded['119-2-00009'], 'senate_gov 119-2-00009'),
    ).toEqual({
      byWhom: 'Vice President of the United States',
      option: 'yes',
    });
  });

  it('is null for the recorded no-tie value (119-2-00244: both fields empty)', () => {
    expect(
      parseSenateTieBreaker('senate_gov', recorded['119-2-00244'], 'senate_gov 119-2-00244'),
    ).toBeNull();
  });

  it('maps Nay to no', () => {
    expect(
      parseSenateTieBreaker(
        'senate_gov',
        { by_whom: 'Vice President of the United States', tie_breaker_vote: 'Nay' },
        'senate_gov x',
      ),
    ).toEqual({ byWhom: 'Vice President of the United States', option: 'no' });
  });

  it('throws on any other vote word', () => {
    expect(() =>
      parseSenateTieBreaker(
        'senate_gov',
        { by_whom: 'VP', tie_breaker_vote: 'Maybe' },
        'senate_gov x',
      ),
    ).toThrow(/Maybe/);
  });

  it('throws on a tie-break vote without a tie-breaker', () => {
    expect(() =>
      parseSenateTieBreaker('senate_gov', { by_whom: '', tie_breaker_vote: 'Yea' }, 'senate_gov x'),
    ).toThrow(WebStoredDataInvalidError);
  });

  it('throws WEB_STORED_DATA_INVALID when a senate_gov vote has no tie_breaker object', () => {
    try {
      parseSenateTieBreaker('senate_gov', null, 'senate_gov 119-2-00001');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(WebStoredDataInvalidError);
      expect((error as WebStoredDataInvalidError).code).toBe(
        WEB_ERROR_CODES.WEB_STORED_DATA_INVALID,
      );
      expect((error as WebStoredDataInvalidError).location.naturalKey).toBe(
        'senate_gov 119-2-00001',
      );
    }
  });

  it('ignores the raw value of every other source', () => {
    for (const source of ['congress_gov', 'openstates', 'manual'] as const) {
      expect(parseSenateTieBreaker(source, { anything: true }, `${source} x`)).toBeNull();
    }
  });
});
