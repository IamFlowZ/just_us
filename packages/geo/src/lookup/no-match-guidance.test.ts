import { describe, expect, it } from 'vitest';
import { renderMissText } from '../command/render-lookup-report.js';
import {
  describeNoMatchGuidance,
  NO_MATCH_EXAMPLE_ADDRESS,
  NO_MATCH_EXAMPLE_INTERSECTION,
} from './no-match-guidance.js';

describe('describeNoMatchGuidance', () => {
  it('is the approved M1-14 §3.8 wording, sentence by sentence, after both lists missed', () => {
    expect(describeNoMatchGuidance(['current', 'census2020'])).toEqual({
      searched:
        'The Census Geocoder found no match for that address in its current or 2020 Census address lists.',
      lead: 'Two things usually help:',
      steps: [
        'Re-enter it with the city, state, and ZIP code, e.g. 200 W Washington St, Indianapolis, IN 46204.',
        "Use a neighbor's house number on your side of the same block, or the nearest intersection, e.g. W Washington St & N Capitol Ave, Indianapolis, IN 46204. Check the districts it shows: a street can be a district boundary, so an intersection can land on the other side.",
      ],
      closing: 'PO boxes do not match; use the street address.',
    });
  });

  it('names only the lists searched', () => {
    expect(describeNoMatchGuidance(['current']).searched).toBe(
      'The Census Geocoder found no match for that address in its current address list.',
    );
    expect(describeNoMatchGuidance(['census2020']).searched).toBe(
      'The Census Geocoder found no match for that address in its 2020 Census address list.',
    );
  });

  it('quotes only the two fixed public examples', () => {
    const steps = describeNoMatchGuidance(['current', 'census2020']).steps.join(' ');
    expect(steps).toContain(NO_MATCH_EXAMPLE_ADDRESS);
    expect(steps).toContain(NO_MATCH_EXAMPLE_INTERSECTION);
  });
});

describe('the CLI output rebuilt from the shared guidance is byte-identical (M2-09 §3.6)', () => {
  // Captured from `renderMissText` on main (49919a0) before the wording moved into this module.
  const BEFORE = {
    both: [
      'The Census Geocoder found no match for that address in its current or 2020 Census address lists.',
      'Two things usually help:',
      '  1. Re-enter it with the city, state, and ZIP code, e.g. 200 W Washington St, Indianapolis, IN 46204.',
      "  2. Use a neighbor's house number on your side of the same block, or the nearest intersection,",
      '     e.g. W Washington St & N Capitol Ave, Indianapolis, IN 46204. Check the districts it shows:',
      '     a street can be a district boundary, so an intersection can land on the other side.',
      'PO boxes do not match; use the street address.',
      '',
    ].join('\n'),
  } as const;

  it('prints the same bytes after both lists missed', () => {
    expect(renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] })).toBe(
      BEFORE.both,
    );
  });

  it('prints the same bytes for a single list, apart from the first line', () => {
    const [, ...rest] = BEFORE.both.split('\n');
    expect(renderMissText({ kind: 'no-match', benchmarksTried: ['current'] })).toBe(
      [
        'The Census Geocoder found no match for that address in its current address list.',
        ...rest,
      ].join('\n'),
    );
    expect(renderMissText({ kind: 'no-match', benchmarksTried: ['census2020'] })).toBe(
      [
        'The Census Geocoder found no match for that address in its 2020 Census address list.',
        ...rest,
      ].join('\n'),
    );
  });
});
