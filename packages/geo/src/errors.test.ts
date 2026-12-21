import { hasErrorCode, isJustUsError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  CENSUS_CONTRACT_VIOLATIONS,
  CensusGeographyContractError,
  DISTRICT_REFERENCE_PROBLEMS,
  DistrictReferenceError,
  GEO_ERROR_CODES,
  LOOKUP_INTERRUPTION_PHASES,
  LookupInterruptedError,
} from './errors.js';

describe('CensusGeographyContractError', () => {
  it('reads like the design example for a CDSESSN mismatch', () => {
    const error = new CensusGeographyContractError({
      violation: 'congress-session-mismatch',
      seat: 'congressional',
      detail: { layerKey: '121st Congressional Districts', cdsessn: '120' },
    });
    expect(error.message).toBe(
      'Census geocoder broke the district-layer contract (congress-session-mismatch, congressional): layer "121st Congressional Districts" has CDSESSN "120". See docs/research/census-geocoder-and-indiana-context.md §A5.',
    );
    expect(error.name).toBe('CensusGeographyContractError');
    expect(error.code).toBe(GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION);
    expect(isJustUsError(error)).toBe(true);
    expect(hasErrorCode(error, 'GEO_CENSUS_CONTRACT_VIOLATION')).toBe(true);
    expect(error.context).toEqual({
      violation: 'congress-session-mismatch',
      seat: 'congressional',
      layerKey: '121st Congressional Districts',
      cdsessn: '120',
    });
    expect(Object.isFrozen(error.detail)).toBe(true);
  });

  it.each([
    [
      'congress-session-mismatch',
      { layerKey: '120th Congressional Districts' },
      'layer "120th Congressional Districts" has no CDSESSN',
    ],
    [
      'multiple-features',
      { layerKey: '2026 State Legislative Districts - Upper', featureCount: 2 },
      'layer "2026 State Legislative Districts - Upper" holds 2 features for one point',
    ],
    [
      'malformed-feature',
      { layerKey: '120th Congressional Districts', issues: ['GEOID: invalid_type'] },
      'layer "120th Congressional Districts" has a malformed feature (GEOID: invalid_type)',
    ],
    [
      'inconsistent-feature',
      { layerKey: '120th Congressional Districts', state: '17', geoid: '1807' },
      'layer "120th Congressional Districts" has STATE "17" but GEOID "1807"',
    ],
    [
      'inconsistent-feature',
      {
        layerKey: '120th Congressional Districts',
        basename: '8',
        geoid: '1807',
        expectedNumber: 7,
      },
      'layer "120th Congressional Districts" has BASENAME "8" but GEOID "1807" is district 7',
    ],
    [
      'unknown-district',
      { layerKey: '120th Congressional Districts', geoid: '1810' },
      'layer "120th Congressional Districts" names GEOID "1810", which is not a seeded Indiana district',
    ],
  ] as const)('describes %s precisely', (violation, detail, description) => {
    const error = new CensusGeographyContractError({ violation, seat: 'congressional', detail });
    expect(error.message).toContain(`(${violation}, congressional): ${description}.`);
  });

  it('covers every violation in the vocabulary', () => {
    for (const violation of CENSUS_CONTRACT_VIOLATIONS) {
      const error = new CensusGeographyContractError({
        violation,
        seat: 'stateHouse',
        detail: { layerKey: '2026 State Legislative Districts - Lower' },
      });
      expect(error.violation).toBe(violation);
      expect(error.message).toMatch(/^Census geocoder broke the district-layer contract/);
    }
  });
});

describe('DistrictReferenceError', () => {
  it('lists every missing code and says how to seed', () => {
    const error = new DistrictReferenceError({
      problem: 'not-found',
      codes: ['IN-SD-46', 'IN-HD-97'],
      cycle: '2022',
    });
    expect(error.message).toBe(
      'No districts rows for IN-SD-46, IN-HD-97 (cycle 2022). Seed reference data: just db-seed (npm run -w @just-us/db seed).',
    );
    expect(error.code).toBe(GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE);
    expect(error.context).toEqual({
      problem: 'not-found',
      codes: ['IN-SD-46', 'IN-HD-97'],
      cycle: '2022',
    });
  });

  it('names the seat and the actual kind for wrong-kind', () => {
    const error = new DistrictReferenceError({
      problem: 'wrong-kind',
      codes: ['IN-SD-46'],
      cycle: '2022',
      detail: { expectedKind: 'congressional district', actualKind: 'state senate district' },
    });
    expect(error.message).toBe(
      'IN-SD-46 was passed as the congressional district but is a state senate district.',
    );
    expect(error.context).toMatchObject({ expectedKind: 'congressional district' });
  });

  it('shows both GEOIDs for geoid-mismatch', () => {
    const error = new DistrictReferenceError({
      problem: 'geoid-mismatch',
      codes: ['IN-CD-07'],
      cycle: '2022',
      detail: { storedCensusGeoid: '1808', censusGeoid: '1807' },
    });
    expect(error.message).toMatch(
      /^districts\.census_geoid for IN-CD-07 \(cycle 2022\) is 1808 but the Census returned 1807\./,
    );
    expect(error.problem).toBe('geoid-mismatch');
    expect(error.codes).toEqual(['IN-CD-07']);
    expect(error.cycle).toBe('2022');
  });

  it('covers every problem in the vocabulary', () => {
    for (const problem of DISTRICT_REFERENCE_PROBLEMS) {
      expect(
        new DistrictReferenceError({ problem, codes: ['IN-HD-97'], cycle: '2022' }).message,
      ).toContain('IN-HD-97');
    }
  });
});

describe('LookupInterruptedError', () => {
  it.each(LOOKUP_INTERRUPTION_PHASES)('names the phase %s and nothing else', (phase) => {
    const error = new LookupInterruptedError(phase);
    expect(error.message).toBe(`Lookup interrupted ${phase}.`);
    expect(error.name).toBe('LookupInterruptedError');
    expect(error.code).toBe(GEO_ERROR_CODES.GEO_LOOKUP_INTERRUPTED);
    expect(hasErrorCode(error, 'GEO_LOOKUP_INTERRUPTED')).toBe(true);
    expect(error.phase).toBe(phase);
    expect(error.context).toEqual({ phase });
  });
});
