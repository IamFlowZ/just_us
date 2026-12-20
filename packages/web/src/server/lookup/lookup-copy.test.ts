import { describe, expect, it } from 'vitest';
import { LOOKUP_COPY, LOOKUP_FORM_COPY } from './lookup-copy.js';

/** Census jargon a resident should never have to read (design §8.1, AC 4). */
const JARGON = /benchmark|geoid|layer|vintage|tiger|cdsessn|fips/i;

/** Every string in the copy, with each function called on representative arguments. */
function collectStrings(value: unknown): readonly string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value === 'function') {
    return [String(value(3)), String(value('congressional')), String(value(120))];
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(collectStrings);
  }
  return [];
}

const ALL_COPY = [...collectStrings(LOOKUP_COPY), ...collectStrings(LOOKUP_FORM_COPY)];

describe('the lookup copy (one file for review)', () => {
  it('has the strings this test walks', () => {
    expect(ALL_COPY.length).toBeGreaterThan(40);
  });

  it.each(ALL_COPY.map((text) => [text.slice(0, 60), text] as const))(
    '"%s…" uses no Census jargon',
    (_label, text) => {
      expect(text).not.toMatch(JARGON);
    },
  );

  it('keeps the approved sentences verbatim', () => {
    expect(LOOKUP_COPY.problems.censusUnavailable).toBe(
      "We could not reach the U.S. Census Bureau's address service, which we use to find your districts. This is usually temporary. Please try again in a few minutes. Your address was not saved.",
    );
    expect(LOOKUP_COPY.problems.error).toBe(
      'Something went wrong on our side, and we could not look up your districts. The problem has been recorded. Please try again later. Your address was not saved.',
    );
    expect(LOOKUP_COPY.formPage.intro).toBe(
      'We send your address to the U.S. Census Bureau to find your districts. We do not save it.',
    );
    expect(LOOKUP_COPY.problems.busy).toBe(
      'Many people are looking up addresses right now. Please try again in a minute.',
    );
  });

  it('starts every 422 title with "Error:"', () => {
    expect(LOOKUP_COPY.problems.titles['invalid-address']).toMatch(/^Error: /);
    expect(LOOKUP_COPY.problems.titles['malformed-form']).toMatch(/^Error: /);
  });
});
