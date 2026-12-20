import { describe, expect, it } from 'vitest';
import { WebStoredDataInvalidError } from '../errors.js';
import { isReaderUrl, parseNullableReaderUrl } from './reader-url.js';

const LOCATION = { table: 'bills', naturalKey: 'hr-1-119', column: 'source_url' } as const;

describe('isReaderUrl', () => {
  it.each([
    ['https://www.congress.gov/bill/119th-congress/house-bill/1', true],
    ['http://iga.in.gov/a.pdf', true],
    ['javascript:alert(1)', false],
    ['data:text/html,x', false],
    ['/relative/path', false],
    ['ftp://example.gov/a', false],
    ['not a url', false],
  ] as const)('%j → %s', (url, expected) => {
    expect(isReaderUrl(url)).toBe(expected);
  });
});

describe('parseNullableReaderUrl', () => {
  it('passes null and http(s) through', () => {
    expect(parseNullableReaderUrl(null, LOCATION)).toBeNull();
    expect(parseNullableReaderUrl('https://iga.in.gov/x', LOCATION)).toBe('https://iga.in.gov/x');
  });

  it('throws WebStoredDataInvalidError naming the row, never the value', () => {
    try {
      parseNullableReaderUrl('javascript:alert(1)', LOCATION);
      expect.unreachable('must throw');
    } catch (error) {
      expect(error).toBeInstanceOf(WebStoredDataInvalidError);
      expect(String(error)).toContain('bills.source_url of hr-1-119');
      expect(String(error)).not.toContain('alert');
    }
  });
});
