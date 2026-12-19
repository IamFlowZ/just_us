import { describe, expect, it } from 'vitest';
import { EVERY_PAGE_OUTCOME, resolvedOutcome } from '../../testing/lookup-test-data.js';
import { LOOKUP_LOG_KEYS, lookupLogLevel, toLookupLogRecord } from './lookup-log.js';
import { LOOKUP_OUTCOME_KINDS } from './lookup-outcome.js';

describe('toLookupLogRecord', () => {
  it('logs the resolved facts: benchmark, codes, counts, roster completeness', () => {
    expect(toLookupLogRecord(resolvedOutcome(), 200, 412)).toEqual({
      outcome: 'resolved',
      benchmark: 'current',
      districtCodes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
      legislatorCount: 5,
      rosterComplete: true,
      httpStatus: 200,
      durationMs: 412,
    });
  });

  it('spreads only the log-safe miss fields (no state code, no GEOID, no layer keys)', () => {
    expect(
      toLookupLogRecord(
        { kind: 'miss', miss: { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' } },
        200,
        1,
      ),
    ).toEqual({ outcome: 'outside-indiana', benchmark: 'current', httpStatus: 200, durationMs: 1 });
    expect(
      toLookupLogRecord(
        {
          kind: 'miss',
          miss: {
            kind: 'placeholder-district',
            seat: 'stateHouse',
            censusGeoid: '18ZZZ',
            benchmark: 'census2020',
          },
        },
        200,
        1,
      ),
    ).toEqual({
      outcome: 'placeholder-district',
      benchmark: 'census2020',
      seat: 'stateHouse',
      httpStatus: 200,
      durationMs: 1,
    });
  });

  it.each(EVERY_PAGE_OUTCOME)(
    '%s: keys are a subset of the closed vocabulary',
    (_label, outcome) => {
      const record = toLookupLogRecord(outcome, 200, 1);
      for (const key of Object.keys(record)) {
        expect(LOOKUP_LOG_KEYS).toContain(key);
      }
      expect(JSON.stringify({ ...record, err: undefined })).not.toMatch(
        /washington|calhoun|4620|4680|zip/i,
      );
    },
  );

  it('adds err for thrown failures only', () => {
    const error = new Error('x');
    expect(toLookupLogRecord({ kind: 'failed', error }, 500, 1).err).toBe(error);
    expect(toLookupLogRecord({ kind: 'busy' }, 503, 1)).not.toHaveProperty('err');
  });
});

describe('lookupLogLevel', () => {
  it('is warn for layer-missing, error for the contract, reference and failed kinds, info otherwise', () => {
    const levels = Object.fromEntries(
      LOOKUP_OUTCOME_KINDS.map((kind) => [kind, lookupLogLevel(kind)]),
    );
    expect(Object.entries(levels).filter(([, level]) => level !== 'info')).toEqual([
      ['layer-missing', 'warn'],
      ['census-contract-violation', 'error'],
      ['district-reference', 'error'],
      ['failed', 'error'],
    ]);
  });
});
